import type { AnyD1Database } from "drizzle-orm/d1";
import { runWithDbHandle } from "../server/dbAdapter";
import { createD1DbHandle } from "../server/dbD1";
import { toUtcDayKey } from "../server/dbCore";
import {
  computeMaxSessionCreditSec,
  generatePlaybackSessionToken,
  hashClientBinding,
  HEARTBEAT_INTERVAL_SECONDS,
  MAX_INTERVAL_CREDIT_SECONDS,
  MIN_HEARTBEAT_GAP_MS,
  persistWatchSecondsCredit,
  SESSION_TTL_MS,
  type PlaybackHeartbeatResult,
  type PlaybackSessionState,
  type PlaybackTelemetryBackend,
  type TelemetryPlaybackState,
} from "../server/playbackTelemetry";

export interface DurableObjectStateLike {
  storage: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    put<T = unknown>(key: string, value: T): Promise<void>;
    deleteAll(): Promise<void>;
    setAlarm(scheduledTime: number | Date): Promise<void>;
  };
}

export interface DurableObjectStubLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

interface DoStartPayload {
  token: string;
  videoId: number;
  publicId: string;
  durationSeconds: number;
  clientBindingHash: string;
  nowMs: number;
}

interface DoHeartbeatPayload {
  seq: number;
  playbackState: TelemetryPlaybackState;
  clientBindingHash: string;
  nowMs: number;
}

export class PlaybackTelemetryDO {
  private readonly state: DurableObjectStateLike;
  private readonly env: { DB?: AnyD1Database };
  private cachedSession: PlaybackSessionState | null | undefined = undefined;
  private inFlight = false;

  constructor(state: DurableObjectStateLike, env: { DB?: AnyD1Database }) {
    this.state = state;
    this.env = env;
  }

  private async getSession(): Promise<PlaybackSessionState | null> {
    if (this.cachedSession !== undefined) {
      return this.cachedSession;
    }
    const stored = await this.state.storage.get<PlaybackSessionState>("session");
    this.cachedSession = stored ?? null;
    return this.cachedSession;
  }

  async alarm(): Promise<void> {
    this.cachedSession = null;
    await this.state.storage.deleteAll();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/start" && request.method === "POST") {
      const payload = (await request.json()) as DoStartPayload;
      const session: PlaybackSessionState = {
        token: payload.token,
        videoId: payload.videoId,
        publicId: payload.publicId,
        clientBindingHash: payload.clientBindingHash,
        inFlight: false,
        lastSeq: 0,
        lastCreditedAtMs: payload.nowMs,
        lastNonPlayingAtMs: payload.nowMs,
        totalCreditedSec: 0,
        maxSessionCreditSec: computeMaxSessionCreditSec(payload.durationSeconds),
        expiresAtMs: payload.nowMs + SESSION_TTL_MS,
      };
      this.cachedSession = session;
      await this.state.storage.put("session", session);
      await this.state.storage.setAlarm(session.expiresAtMs);

      return Response.json({
        sessionToken: session.token,
        heartbeatIntervalSeconds: HEARTBEAT_INTERVAL_SECONDS,
        maxIntervalCreditSeconds: MAX_INTERVAL_CREDIT_SECONDS,
      });
    }

    if (url.pathname === "/heartbeat" && request.method === "POST") {
      const payload = (await request.json()) as DoHeartbeatPayload;
      const dayKey = toUtcDayKey(new Date(payload.nowMs));

      if (this.inFlight) {
        const current = await this.getSession();
        return Response.json({
          accepted: false,
          creditedSeconds: 0,
          totalSessionCreditedSeconds: current?.totalCreditedSec ?? 0,
          dayKey,
          reason: "throttled",
        } satisfies PlaybackHeartbeatResult);
      }

      this.inFlight = true;
      try {
        const session = await this.getSession();
        if (!session || session.expiresAtMs <= payload.nowMs) {
          if (session) {
            this.cachedSession = null;
            await this.state.storage.deleteAll();
          }
          return Response.json({
            accepted: false,
            creditedSeconds: 0,
            totalSessionCreditedSeconds: 0,
            dayKey,
            reason: "invalid_or_expired_session",
          } satisfies PlaybackHeartbeatResult);
        }

        if (session.clientBindingHash !== payload.clientBindingHash) {
          return Response.json({
            accepted: false,
            creditedSeconds: 0,
            totalSessionCreditedSeconds: session.totalCreditedSec,
            dayKey,
            reason: "client_mismatch",
          } satisfies PlaybackHeartbeatResult);
        }

        if (!Number.isInteger(payload.seq) || payload.seq <= session.lastSeq) {
          return Response.json({
            accepted: false,
            creditedSeconds: 0,
            totalSessionCreditedSeconds: session.totalCreditedSec,
            dayKey,
            reason: "duplicate_or_out_of_order_seq",
          } satisfies PlaybackHeartbeatResult);
        }

        const prevSnapshot = {
          lastSeq: session.lastSeq,
          lastCreditedAtMs: session.lastCreditedAtMs,
          lastNonPlayingAtMs: session.lastNonPlayingAtMs,
          totalCreditedSec: session.totalCreditedSec,
          expiresAtMs: session.expiresAtMs,
        };

        session.lastSeq = payload.seq;
        session.expiresAtMs = payload.nowMs + SESSION_TTL_MS;

        if (payload.playbackState !== "playing") {
          session.lastNonPlayingAtMs = payload.nowMs;
          await this.state.storage.put("session", session);
          await this.state.storage.setAlarm(session.expiresAtMs);
          return Response.json({
            accepted: true,
            creditedSeconds: 0,
            totalSessionCreditedSeconds: session.totalCreditedSec,
            dayKey,
            reason: "non_playing_state",
          } satisfies PlaybackHeartbeatResult);
        }

        if (payload.nowMs - session.lastCreditedAtMs < MIN_HEARTBEAT_GAP_MS) {
          await this.state.storage.put("session", session);
          await this.state.storage.setAlarm(session.expiresAtMs);
          return Response.json({
            accepted: false,
            creditedSeconds: 0,
            totalSessionCreditedSeconds: session.totalCreditedSec,
            dayKey,
            reason: "throttled",
          } satisfies PlaybackHeartbeatResult);
        }

        const remainingBudget = session.maxSessionCreditSec - session.totalCreditedSec;
        if (remainingBudget <= 0) {
          await this.state.storage.put("session", session);
          await this.state.storage.setAlarm(session.expiresAtMs);
          return Response.json({
            accepted: true,
            creditedSeconds: 0,
            totalSessionCreditedSeconds: session.totalCreditedSec,
            dayKey,
            reason: "session_cap_reached",
          } satisfies PlaybackHeartbeatResult);
        }

        const activeSinceMs = Math.max(
          session.lastCreditedAtMs,
          session.lastNonPlayingAtMs
        );
        const serverElapsedSec = Math.floor((payload.nowMs - activeSinceMs) / 1000);
        if (serverElapsedSec <= 0) {
          await this.state.storage.put("session", session);
          await this.state.storage.setAlarm(session.expiresAtMs);
          return Response.json({
            accepted: false,
            creditedSeconds: 0,
            totalSessionCreditedSeconds: session.totalCreditedSec,
            dayKey,
            reason: "elapsed_too_small",
          } satisfies PlaybackHeartbeatResult);
        }

        const boundedSec = Math.min(MAX_INTERVAL_CREDIT_SECONDS, serverElapsedSec);
        const creditedSeconds = Math.min(boundedSec, remainingBudget);

        session.lastCreditedAtMs = payload.nowMs;
        session.totalCreditedSec += creditedSeconds;

        try {
          if (this.env.DB) {
            const dbHandle = createD1DbHandle(this.env.DB);
            await runWithDbHandle(dbHandle, () =>
              persistWatchSecondsCredit(
                session.videoId,
                dayKey,
                creditedSeconds,
                payload.nowMs
              )
            );
          } else {
            await persistWatchSecondsCredit(
              session.videoId,
              dayKey,
              creditedSeconds,
              payload.nowMs
            );
          }
          await this.state.storage.put("session", session);
          await this.state.storage.setAlarm(session.expiresAtMs);
        } catch (err) {
          session.lastSeq = prevSnapshot.lastSeq;
          session.lastCreditedAtMs = prevSnapshot.lastCreditedAtMs;
          session.lastNonPlayingAtMs = prevSnapshot.lastNonPlayingAtMs;
          session.totalCreditedSec = prevSnapshot.totalCreditedSec;
          session.expiresAtMs = prevSnapshot.expiresAtMs;
          throw err;
        }

        return Response.json({
          accepted: true,
          creditedSeconds,
          totalSessionCreditedSeconds: session.totalCreditedSec,
          dayKey,
          reason: "credited",
        } satisfies PlaybackHeartbeatResult);
      } finally {
        this.inFlight = false;
      }
    }

    if (url.pathname === "/lookup" && request.method === "GET") {
      const session = await this.getSession();
      return Response.json({ publicId: session?.publicId ?? null });
    }

    return new Response("Not Found", { status: 404 });
  }
}

export function createDoPlaybackTelemetryBackend(
  namespace: DurableObjectNamespaceLike
): PlaybackTelemetryBackend {
  return {
    async startSession({ videoId, publicId, durationSeconds, clientKey, nowMs }) {
      const token = generatePlaybackSessionToken();
      const clientBindingHash = await hashClientBinding(clientKey);
      const stub = namespace.get(namespace.idFromName(token));
      const res = await stub.fetch("https://playback-telemetry.internal/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          videoId,
          publicId,
          durationSeconds,
          clientBindingHash,
          nowMs,
        } satisfies DoStartPayload),
      });
      if (!res.ok) {
        throw new Error(`Playback telemetry DO /start failed (${res.status})`);
      }
      return res.json();
    },

    async recordHeartbeat({
      sessionToken,
      seq,
      playbackState,
      clientKey,
      nowMs,
      verifyVideoAccessible,
    }) {
      const clientBindingHash = await hashClientBinding(clientKey);
      const stub = namespace.get(namespace.idFromName(sessionToken));

      // Verify target video accessibility cleanly in caller context using request viewer identity
      const lookupRes = await stub.fetch("https://playback-telemetry.internal/lookup");
      if (lookupRes.ok) {
        const lookup = (await lookupRes.json()) as { publicId: string | null };
        if (lookup.publicId) {
          await verifyVideoAccessible(lookup.publicId);
        }
      }

      const res = await stub.fetch("https://playback-telemetry.internal/heartbeat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seq,
          playbackState,
          clientBindingHash,
          nowMs,
        } satisfies DoHeartbeatPayload),
      });
      if (!res.ok) {
        throw new Error(`Playback telemetry DO /heartbeat failed (${res.status})`);
      }
      return res.json();
    },
  };
}
