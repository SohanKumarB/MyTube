import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { videoDailyMetrics, type User } from "../drizzle/schema";
import { resolveDbHandle } from "./dbAdapter";
import { toUtcDayKey } from "./dbCore";
import { assertAccessibleVideo, SocialError } from "./socialDb";

export const HEARTBEAT_INTERVAL_SECONDS = 15;
export const MIN_HEARTBEAT_GAP_MS = 5_000;
export const MAX_INTERVAL_CREDIT_SECONDS = 20;
export const SESSION_TTL_MS = 30 * 60 * 1000;
export const MAX_ACTIVE_SESSIONS = 10_000;

export type TelemetryPlaybackState = "playing" | "paused" | "ended" | "buffering" | "inactive";

export type HeartbeatFailureReason =
  | "credited"
  | "invalid_or_expired_session"
  | "client_mismatch"
  | "duplicate_or_out_of_order_seq"
  | "non_playing_state"
  | "throttled"
  | "session_cap_reached"
  | "elapsed_too_small";

export interface PlaybackSessionResult {
  sessionToken: string;
  heartbeatIntervalSeconds: number;
  maxIntervalCreditSeconds: number;
}

export interface PlaybackHeartbeatResult {
  accepted: boolean;
  creditedSeconds: number;
  totalSessionCreditedSeconds: number;
  dayKey: string;
  reason: HeartbeatFailureReason;
}

export interface PlaybackTelemetryBackend {
  startSession(input: {
    videoId: number;
    publicId: string;
    durationSeconds: number;
    clientKey: string;
    nowMs: number;
  }): Promise<PlaybackSessionResult>;
  recordHeartbeat(input: {
    sessionToken: string;
    seq: number;
    playbackState: TelemetryPlaybackState;
    clientKey: string;
    nowMs: number;
    verifyVideoAccessible: (publicId: string) => Promise<void>;
  }): Promise<PlaybackHeartbeatResult>;
}

export interface PlaybackSessionState {
  token: string;
  videoId: number;
  publicId: string;
  clientBindingHash: string;
  inFlight: boolean;
  lastSeq: number;
  lastCreditedAtMs: number;
  lastNonPlayingAtMs: number;
  totalCreditedSec: number;
  maxSessionCreditSec: number;
  expiresAtMs: number;
}

const playbackSessions = new Map<string, PlaybackSessionState>();
const clientBindingHashCache = new Map<string, string>();
const MAX_CLIENT_BINDING_CACHE = 512;
const scopedTelemetryBackend = new AsyncLocalStorage<PlaybackTelemetryBackend>();

export function runWithPlaybackTelemetry<T>(
  backend: PlaybackTelemetryBackend,
  fn: () => T
): T {
  return scopedTelemetryBackend.run(backend, fn);
}

export async function hashClientBinding(clientKey: string): Promise<string> {
  const cached = clientBindingHashCache.get(clientKey);
  if (cached) return cached;

  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(clientKey)
  );
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 8; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  if (clientBindingHashCache.size >= MAX_CLIENT_BINDING_CACHE) {
    const oldest = clientBindingHashCache.keys().next().value;
    if (oldest !== undefined) clientBindingHashCache.delete(oldest);
  }
  clientBindingHashCache.set(clientKey, hex);
  return hex;
}

export function generatePlaybackSessionToken(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(18));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `pb_${encoded}`;
}

export function computeMaxSessionCreditSec(durationSeconds: number): number {
  return Math.max(
    180,
    Math.min(6 * 3600, durationSeconds > 0 ? durationSeconds * 2 : 3600)
  );
}

export async function persistWatchSecondsCredit(
  videoId: number,
  dayKey: string,
  creditedSeconds: number,
  nowMs: number
): Promise<void> {
  const { drizzle: db } = await resolveDbHandle();
  const nowDate = new Date(nowMs);
  await db
    .insert(videoDailyMetrics)
    .values({
      videoId,
      dayKey,
      viewsCount: 0,
      watchSeconds: creditedSeconds,
      updatedAt: nowDate,
    })
    .onConflictDoUpdate({
      target: [videoDailyMetrics.videoId, videoDailyMetrics.dayKey],
      set: {
        watchSeconds: sql`${videoDailyMetrics.watchSeconds} + ${creditedSeconds}`,
        updatedAt: nowDate,
      },
    });
}

function pruneExpiredSessions(nowMs: number): void {
  if (playbackSessions.size === 0) return;
  playbackSessions.forEach((session, token) => {
    if (session.expiresAtMs <= nowMs) {
      playbackSessions.delete(token);
    }
  });
  while (playbackSessions.size >= MAX_ACTIVE_SESSIONS) {
    const oldestKey = playbackSessions.keys().next().value;
    if (!oldestKey) break;
    playbackSessions.delete(oldestKey);
  }
}

export function clearPlaybackSessions(): void {
  playbackSessions.clear();
}

export function getActivePlaybackSessionCount(): number {
  return playbackSessions.size;
}

const inMemoryTelemetryBackend: PlaybackTelemetryBackend = {
  async startSession({ videoId, publicId, durationSeconds, clientKey, nowMs }) {
    pruneExpiredSessions(nowMs);

    const token = generatePlaybackSessionToken();
    const maxSessionCreditSec = computeMaxSessionCreditSec(durationSeconds);
    const clientBindingHash =
      clientBindingHashCache.get(clientKey) ?? (await hashClientBinding(clientKey));

    playbackSessions.set(token, {
      token,
      videoId,
      publicId,
      clientBindingHash,
      inFlight: false,
      lastSeq: 0,
      lastCreditedAtMs: nowMs,
      lastNonPlayingAtMs: nowMs,
      totalCreditedSec: 0,
      maxSessionCreditSec,
      expiresAtMs: nowMs + SESSION_TTL_MS,
    });

    return {
      sessionToken: token,
      heartbeatIntervalSeconds: HEARTBEAT_INTERVAL_SECONDS,
      maxIntervalCreditSeconds: MAX_INTERVAL_CREDIT_SECONDS,
    };
  },

  async recordHeartbeat({
    sessionToken,
    seq,
    playbackState,
    clientKey,
    nowMs,
    verifyVideoAccessible,
  }) {
    const clientBindingHash =
      clientBindingHashCache.get(clientKey) ?? (await hashClientBinding(clientKey));
    const session = playbackSessions.get(sessionToken);
    const dayKey = toUtcDayKey(new Date(nowMs));

    if (!session || session.expiresAtMs <= nowMs) {
      if (session) playbackSessions.delete(sessionToken);
      return {
        accepted: false,
        creditedSeconds: 0,
        totalSessionCreditedSeconds: 0,
        dayKey,
        reason: "invalid_or_expired_session",
      };
    }

    if (session.clientBindingHash !== clientBindingHash) {
      return {
        accepted: false,
        creditedSeconds: 0,
        totalSessionCreditedSeconds: session.totalCreditedSec,
        dayKey,
        reason: "client_mismatch",
      };
    }

    // Acquire per-session lock synchronously before any async operation so concurrent
    // heartbeat requests for the same token cannot race on seq, gap, or credit budget.
    if (session.inFlight) {
      return {
        accepted: false,
        creditedSeconds: 0,
        totalSessionCreditedSeconds: session.totalCreditedSec,
        dayKey,
        reason: "throttled",
      };
    }

    session.inFlight = true;
    const prevSnapshot = {
      lastSeq: session.lastSeq,
      lastCreditedAtMs: session.lastCreditedAtMs,
      lastNonPlayingAtMs: session.lastNonPlayingAtMs,
      totalCreditedSec: session.totalCreditedSec,
      expiresAtMs: session.expiresAtMs,
    };

    try {
      await verifyVideoAccessible(session.publicId);

      if (!Number.isInteger(seq) || seq <= session.lastSeq) {
        return {
          accepted: false,
          creditedSeconds: 0,
          totalSessionCreditedSeconds: session.totalCreditedSec,
          dayKey,
          reason: "duplicate_or_out_of_order_seq",
        };
      }

      session.lastSeq = seq;
      session.expiresAtMs = nowMs + SESSION_TTL_MS;

      if (playbackState !== "playing") {
        session.lastNonPlayingAtMs = nowMs;
        return {
          accepted: true,
          creditedSeconds: 0,
          totalSessionCreditedSeconds: session.totalCreditedSec,
          dayKey,
          reason: "non_playing_state",
        };
      }

      if (nowMs - session.lastCreditedAtMs < MIN_HEARTBEAT_GAP_MS) {
        return {
          accepted: false,
          creditedSeconds: 0,
          totalSessionCreditedSeconds: session.totalCreditedSec,
          dayKey,
          reason: "throttled",
        };
      }

      const remainingBudget = session.maxSessionCreditSec - session.totalCreditedSec;
      if (remainingBudget <= 0) {
        return {
          accepted: true,
          creditedSeconds: 0,
          totalSessionCreditedSeconds: session.totalCreditedSec,
          dayKey,
          reason: "session_cap_reached",
        };
      }

      const activeSinceMs = Math.max(session.lastCreditedAtMs, session.lastNonPlayingAtMs);
      const serverElapsedSec = Math.floor((nowMs - activeSinceMs) / 1000);
      if (serverElapsedSec <= 0) {
        return {
          accepted: false,
          creditedSeconds: 0,
          totalSessionCreditedSeconds: session.totalCreditedSec,
          dayKey,
          reason: "elapsed_too_small",
        };
      }

      const boundedSec = Math.min(MAX_INTERVAL_CREDIT_SECONDS, serverElapsedSec);
      const creditedSeconds = Math.min(boundedSec, remainingBudget);

      session.lastCreditedAtMs = nowMs;
      session.totalCreditedSec += creditedSeconds;

      try {
        await persistWatchSecondsCredit(session.videoId, dayKey, creditedSeconds, nowMs);
      } catch (dbErr) {
        session.lastSeq = prevSnapshot.lastSeq;
        session.lastCreditedAtMs = prevSnapshot.lastCreditedAtMs;
        session.lastNonPlayingAtMs = prevSnapshot.lastNonPlayingAtMs;
        session.totalCreditedSec = prevSnapshot.totalCreditedSec;
        session.expiresAtMs = prevSnapshot.expiresAtMs;
        throw dbErr;
      }

      return {
        accepted: true,
        creditedSeconds,
        totalSessionCreditedSeconds: session.totalCreditedSec,
        dayKey,
        reason: "credited",
      };
    } finally {
      session.inFlight = false;
    }
  },
};

export async function startPlaybackSession(
  videoPublicId: string,
  viewer: User | null,
  clientKey: string,
  nowMs: number = Date.now()
): Promise<PlaybackSessionResult> {
  const { video } = await assertAccessibleVideo(videoPublicId, viewer);
  const backend = scopedTelemetryBackend.getStore() ?? inMemoryTelemetryBackend;
  return backend.startSession({
    videoId: video.id,
    publicId: video.publicId,
    durationSeconds: video.durationSeconds,
    clientKey,
    nowMs,
  });
}

export async function recordPlaybackHeartbeat(
  input: {
    sessionToken: string;
    seq: number;
    playbackState: TelemetryPlaybackState;
    positionSeconds?: number;
  },
  viewer: User | null,
  clientKey: string,
  nowMs: number = Date.now()
): Promise<PlaybackHeartbeatResult> {
  const backend = scopedTelemetryBackend.getStore() ?? inMemoryTelemetryBackend;
  return backend.recordHeartbeat({
    sessionToken: input.sessionToken,
    seq: input.seq,
    playbackState: input.playbackState,
    clientKey,
    nowMs,
    verifyVideoAccessible: async (publicId: string) => {
      await assertAccessibleVideo(publicId, viewer);
    },
  });
}

export function mapTelemetryError(error: unknown): never {
  if (error instanceof SocialError) {
    throw error;
  }
  throw error;
}
