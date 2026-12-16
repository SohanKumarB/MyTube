import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLAYBACK_PREFS,
  PLAYBACK_PREFS_KEY,
  buildWatchHref,
  findNextPlaylistItemPublicId,
  getPlaybackRateNumber,
  loadPlaybackPrefs,
  normalizePlaybackPrefs,
  parseResumeParam,
  resolveInitialHistoryProgress,
  resolveSafeResumeTime,
  savePlaybackPrefs,
} from "./playbackPrefs";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

describe("playbackPrefs", () => {
  it("falls back safely when storage is missing, corrupted, or contains invalid fields", () => {
    expect(loadPlaybackPrefs(null)).toEqual(DEFAULT_PLAYBACK_PREFS);
    expect(loadPlaybackPrefs(createMemoryStorage())).toEqual(DEFAULT_PLAYBACK_PREFS);
    expect(loadPlaybackPrefs(createMemoryStorage({ [PLAYBACK_PREFS_KEY]: "{bad json" }))).toEqual(
      DEFAULT_PLAYBACK_PREFS
    );
    expect(
      loadPlaybackPrefs(
        createMemoryStorage({
          [PLAYBACK_PREFS_KEY]: JSON.stringify({ defaultSpeed: "99", autoplayNext: "yes" }),
        })
      )
    ).toEqual(DEFAULT_PLAYBACK_PREFS);
    expect(normalizePlaybackPrefs(null)).toEqual(DEFAULT_PLAYBACK_PREFS);
  });

  it("saves and loads valid speeds and autoplay flags cleanly", () => {
    const storage = createMemoryStorage();
    const saved = savePlaybackPrefs({ defaultSpeed: "1.5", autoplayNext: false }, storage);
    expect(saved).toEqual({ defaultSpeed: "1.5", autoplayNext: false });
    expect(loadPlaybackPrefs(storage)).toEqual({ defaultSpeed: "1.5", autoplayNext: false });
    expect(getPlaybackRateNumber(saved)).toBe(1.5);
  });

  it("parses ?t= query parameters strictly and rejects malformed or non-positive values", () => {
    expect(parseResumeParam("")).toBeNull();
    expect(parseResumeParam("?t=0")).toBeNull();
    expect(parseResumeParam("?t=-12")).toBeNull();
    expect(parseResumeParam("?t=abc")).toBeNull();
    expect(parseResumeParam("?t=12abc")).toBeNull();
    expect(parseResumeParam("?t=Infinity")).toBeNull();
    expect(parseResumeParam("?t=47.8")).toBe(47);
    expect(parseResumeParam("?list=pl1&t=125")).toBe(125);
  });

  it("validates resume seek position against video duration and avoids near-end completed seeks", () => {
    expect(resolveSafeResumeTime(45, 200)).toBe(45);
    // Completed or within completion tail -> restart from 0 (null)
    expect(resolveSafeResumeTime(199, 200)).toBeNull();
    expect(resolveSafeResumeTime(200, 200)).toBeNull();
    expect(resolveSafeResumeTime(500, 200)).toBeNull();
    // Handles short clips proportionally
    expect(resolveSafeResumeTime(2, 5)).toBe(2);
    expect(resolveSafeResumeTime(5, 5)).toBeNull();
    // Invalid durations or offsets
    expect(resolveSafeResumeTime(45, 0)).toBeNull();
    expect(resolveSafeResumeTime(-5, 200)).toBeNull();
    expect(resolveSafeResumeTime(null, 200)).toBeNull();
  });

  it("builds watch URLs with ?t= only when resumable and preserves playlist params", () => {
    expect(buildWatchHref("vid-1", { resumeSeconds: 0, durationSeconds: 120 })).toBe("/watch/vid-1");
    expect(buildWatchHref("vid-1", { resumeSeconds: 64, durationSeconds: 120 })).toBe(
      "/watch/vid-1?t=64"
    );
    // Completed entry omits ?t=
    expect(buildWatchHref("vid-1", { resumeSeconds: 119, durationSeconds: 120 })).toBe(
      "/watch/vid-1"
    );
    // Unknown DB duration still passes ?t= so WatchPage validates once metadata loads
    expect(buildWatchHref("vid-1", { resumeSeconds: 30, durationSeconds: 0 })).toBe(
      "/watch/vid-1?t=30"
    );
    expect(buildWatchHref("vid-2", { list: "pl-9", autoplay: true })).toBe(
      "/watch/vid-2?list=pl-9&autoplay=1"
    );
  });

  it("finds next playlist item only inside an active playlist sequence", () => {
    const items = [
      { video: { publicId: "v1" } },
      { video: { publicId: "v2" } },
      { video: { publicId: "v3" } },
    ];
    expect(findNextPlaylistItemPublicId(items, "v1")).toBe("v2");
    expect(findNextPlaylistItemPublicId(items, "v2")).toBe("v3");
    expect(findNextPlaylistItemPublicId(items, "v3")).toBeNull();
    expect(findNextPlaylistItemPublicId(items, "missing")).toBeNull();
    expect(findNextPlaylistItemPublicId([], "v1")).toBeNull();
  });

  it("never persists unvalidated ?t= initial history progress when duration is unknown", () => {
    // Unknown or invalid duration rejects large URL offsets -> persists 0 (preserving existing DB progress)
    expect(resolveInitialHistoryProgress(99999, 0)).toBe(0);
    expect(resolveInitialHistoryProgress(99999, null)).toBe(0);
    expect(resolveInitialHistoryProgress(45, undefined)).toBe(0);
    expect(resolveInitialHistoryProgress(45, -10)).toBe(0);

    // Known duration accepts valid in-range offsets and rejects out-of-range offsets
    expect(resolveInitialHistoryProgress(45, 200)).toBe(45);
    expect(resolveInitialHistoryProgress(99999, 200)).toBe(0);
    expect(resolveInitialHistoryProgress(199, 200)).toBe(0);
  });
});
