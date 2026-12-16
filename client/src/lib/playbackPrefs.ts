export const PLAYBACK_PREFS_KEY = "mytube.playback_prefs.v1";

export const ALLOWED_PLAYBACK_SPEEDS = ["1", "1.25", "1.5", "1.75", "2"] as const;
export type PlaybackSpeedOption = (typeof ALLOWED_PLAYBACK_SPEEDS)[number];

export interface PlaybackPrefs {
  defaultSpeed: PlaybackSpeedOption;
  autoplayNext: boolean;
}

export const DEFAULT_PLAYBACK_PREFS: PlaybackPrefs = {
  defaultSpeed: "1",
  autoplayNext: true,
};

const MAX_RESUME_SECONDS = 86_400 * 30;
const COMPLETION_MARGIN_MAX_SECONDS = 2;
const COMPLETION_MARGIN_RATIO = 0.1;

function isAllowedSpeed(value: string): value is PlaybackSpeedOption {
  return (ALLOWED_PLAYBACK_SPEEDS as readonly string[]).includes(value);
}

/**
 * Validates and normalizes untrusted playback preference payloads to safe defaults.
 */
export function normalizePlaybackPrefs(raw: unknown): PlaybackPrefs {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_PLAYBACK_PREFS };
  }

  const candidate = raw as Record<string, unknown>;
  const rawSpeed =
    typeof candidate.defaultSpeed === "string"
      ? candidate.defaultSpeed.trim()
      : typeof candidate.defaultSpeed === "number" && Number.isFinite(candidate.defaultSpeed)
        ? String(candidate.defaultSpeed)
        : "";

  const normalizedSpeedCandidate = rawSpeed === "1.0" ? "1" : rawSpeed;
  const defaultSpeed: PlaybackSpeedOption = isAllowedSpeed(normalizedSpeedCandidate)
    ? normalizedSpeedCandidate
    : DEFAULT_PLAYBACK_PREFS.defaultSpeed;

  const autoplayNext =
    typeof candidate.autoplayNext === "boolean"
      ? candidate.autoplayNext
      : DEFAULT_PLAYBACK_PREFS.autoplayNext;

  return { defaultSpeed, autoplayNext };
}

function getDefaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadPlaybackPrefs(
  storage: Pick<Storage, "getItem"> | null = getDefaultStorage()
): PlaybackPrefs {
  if (!storage) return { ...DEFAULT_PLAYBACK_PREFS };
  try {
    const raw = storage.getItem(PLAYBACK_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PLAYBACK_PREFS };
    return normalizePlaybackPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PLAYBACK_PREFS };
  }
}

export function savePlaybackPrefs(
  prefs: PlaybackPrefs,
  storage: Pick<Storage, "setItem"> | null = getDefaultStorage()
): PlaybackPrefs {
  const normalized = normalizePlaybackPrefs(prefs);
  if (!storage) return normalized;
  try {
    storage.setItem(PLAYBACK_PREFS_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or private-browsing failures
  }
  return normalized;
}

export function getPlaybackRateNumber(prefs: Pick<PlaybackPrefs, "defaultSpeed">): number {
  const parsed = Number(prefs.defaultSpeed);
  if (!Number.isFinite(parsed) || parsed <= 0) return 1;
  return parsed;
}

/**
 * Returns the position threshold at or beyond which a video is considered finished
 * so resuming starts from 0 instead of jumping directly into onEnded.
 */
export function getCompletionThresholdSeconds(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  const margin = Math.min(COMPLETION_MARGIN_MAX_SECONDS, durationSeconds * COMPLETION_MARGIN_RATIO);
  return Math.max(0, durationSeconds - margin);
}

/**
 * Parses a positive numeric ?t=<seconds> query parameter strictly; returns null for
 * missing, zero, negative, non-finite, or malformed values.
 */
export function parseResumeParam(search: string): number | null {
  if (!search) return null;
  const raw = new URLSearchParams(search).get("t")?.trim() ?? "";
  if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_RESUME_SECONDS) {
    return null;
  }
  return Math.floor(value);
}

/**
 * Validates a requested resume offset against the actual video duration.
 * Returns null if the position is invalid or the video was already effectively completed.
 */
export function resolveSafeResumeTime(
  requestedSeconds: number | null | undefined,
  durationSeconds: number | null | undefined
): number | null {
  if (
    typeof requestedSeconds !== "number" ||
    !Number.isFinite(requestedSeconds) ||
    requestedSeconds <= 0
  ) {
    return null;
  }
  if (
    typeof durationSeconds !== "number" ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return null;
  }

  const threshold = getCompletionThresholdSeconds(durationSeconds);
  if (threshold <= 0 || requestedSeconds >= threshold) {
    return null;
  }

  return Math.floor(requestedSeconds);
}

/**
 * Computes initial progress to persist on WatchPage open.
 * Never trusts an unvalidated URL ?t= offset when database duration is unknown (<= 0).
 */
export function resolveInitialHistoryProgress(
  requestedSeconds: number | null | undefined,
  knownDurationSeconds: number | null | undefined
): number {
  if (
    typeof knownDurationSeconds !== "number" ||
    !Number.isFinite(knownDurationSeconds) ||
    knownDurationSeconds <= 0
  ) {
    return 0;
  }
  return resolveSafeResumeTime(requestedSeconds, knownDurationSeconds) ?? 0;
}

export function buildWatchHref(
  videoPublicId: string,
  options?: {
    list?: string | null;
    resumeSeconds?: number | null;
    durationSeconds?: number | null;
    autoplay?: boolean;
  }
): string {
  const params = new URLSearchParams();
  if (options?.list) {
    params.set("list", options.list);
  }
  if (
    typeof options?.resumeSeconds === "number" &&
    Number.isFinite(options.resumeSeconds) &&
    options.resumeSeconds > 0
  ) {
    const cleanResume = Math.floor(options.resumeSeconds);
    const knownDuration =
      typeof options.durationSeconds === "number" &&
      Number.isFinite(options.durationSeconds) &&
      options.durationSeconds > 0
        ? options.durationSeconds
        : null;
    const isCompleted =
      knownDuration !== null && cleanResume >= getCompletionThresholdSeconds(knownDuration);
    if (cleanResume > 0 && !isCompleted) {
      params.set("t", String(cleanResume));
    }
  }
  if (options?.autoplay) {
    params.set("autoplay", "1");
  }
  const query = params.toString();
  return query ? `/watch/${videoPublicId}?${query}` : `/watch/${videoPublicId}`;
}

export function findNextPlaylistItemPublicId(
  items: ReadonlyArray<{ video: { publicId: string } }>,
  currentPublicId: string
): string | null {
  if (!currentPublicId || items.length === 0) return null;
  const idx = items.findIndex((item) => item.video.publicId === currentPublicId);
  if (idx < 0 || idx + 1 >= items.length) return null;
  return items[idx + 1]?.video.publicId ?? null;
}
