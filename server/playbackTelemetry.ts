import { sql } from "drizzle-orm";
import crypto from "node:crypto";
import { videoDailyMetrics, type User } from "../drizzle/schema";
import { getDb, toUtcDayKey } from "./db";
import { assertAccessibleVideo, SocialError } from "./socialDb";

export const HEARTBEAT_INTERVAL_SECONDS = 15;
export const MIN_HEARTBEAT_GAP_MS = 5_000;
export const MAX_INTERVAL_CREDIT_SECONDS = 20;
export const SESSION_TTL_MS = 30 * 60 * 1000;
export const MAX_ACTIVE_SESSIONS = 10_000;

export type TelemetryPlaybackState = "playing" | "paused" | "ended" | "buffering" | "inactive";

interface PlaybackSessionState {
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

function hashClientBinding(clientKey: string): string {
  return crypto.createHash("sha256").update(clientKey).digest("hex").slice(0, 16);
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

export async function startPlaybackSession(
  videoPublicId: string,
  viewer: User | null,
  clientKey: string,
  nowMs: number = Date.now()
): Promise<{
  sessionToken: string;
  heartbeatIntervalSeconds: number;
  maxIntervalCreditSeconds: number;
}> {
  const { video } = await assertAccessibleVideo(videoPublicId, viewer);

  pruneExpiredSessions(nowMs);

  const token = `pb_${crypto.randomBytes(18).toString("base64url")}`;
  // Allow up to 2x video duration (min 180s, max 6h) for rewatching/slower playback per session
  const maxSessionCreditSec = Math.max(
    180,
    Math.min(6 * 3600, video.durationSeconds > 0 ? video.durationSeconds * 2 : 3600)
  );

  playbackSessions.set(token, {
    token,
    videoId: video.id,
    publicId: video.publicId,
    clientBindingHash: hashClientBinding(clientKey),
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
): Promise<{
  accepted: boolean;
  creditedSeconds: number;
  totalSessionCreditedSeconds: number;
  dayKey: string;
  reason:
    | "credited"
    | "invalid_or_expired_session"
    | "client_mismatch"
    | "duplicate_or_out_of_order_seq"
    | "non_playing_state"
    | "throttled"
    | "session_cap_reached"
    | "elapsed_too_small";
}> {
  const session = playbackSessions.get(input.sessionToken);
  const dayKey = toUtcDayKey(new Date(nowMs));

  if (!session || session.expiresAtMs <= nowMs) {
    if (session) playbackSessions.delete(input.sessionToken);
    return {
      accepted: false,
      creditedSeconds: 0,
      totalSessionCreditedSeconds: 0,
      dayKey,
      reason: "invalid_or_expired_session",
    };
  }

  if (session.clientBindingHash !== hashClientBinding(clientKey)) {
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
    // Re-verify the target video has not become private/blocked mid-session.
    await assertAccessibleVideo(session.publicId, viewer);

    if (!Number.isInteger(input.seq) || input.seq <= session.lastSeq) {
      return {
        accepted: false,
        creditedSeconds: 0,
        totalSessionCreditedSeconds: session.totalCreditedSec,
        dayKey,
        reason: "duplicate_or_out_of_order_seq",
      };
    }

    session.lastSeq = input.seq;
    session.expiresAtMs = nowMs + SESSION_TTL_MS;

    if (input.playbackState !== "playing") {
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

    // Strictly bound watch time by server wall-clock elapsed seconds and per-heartbeat ceiling.
    const boundedSec = Math.min(MAX_INTERVAL_CREDIT_SECONDS, serverElapsedSec);
    const creditedSeconds = Math.min(boundedSec, remainingBudget);

    session.lastCreditedAtMs = nowMs;
    session.totalCreditedSec += creditedSeconds;

    try {
      const db = await getDb();
      const nowDate = new Date(nowMs);
      await db
        .insert(videoDailyMetrics)
        .values({
          videoId: session.videoId,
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
    } catch (dbErr) {
      // Restore session counters cleanly if persisting watch time fails.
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
}

export function mapTelemetryError(error: unknown): never {
  if (error instanceof SocialError) {
    throw error;
  }
  throw error;
}
