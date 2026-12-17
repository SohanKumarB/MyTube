import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WatchHistorySyncController } from "./watchHistorySync";
import {
  WatchPlayerController,
  type WatchVideoElementLike,
} from "./watchPlayerController";

function createFakeVideoElement(overrides: Partial<WatchVideoElementLike> = {}) {
  let playCalls = 0;
  const el: WatchVideoElementLike & { getPlayCalls: () => number } = {
    currentTime: 0,
    duration: 200,
    readyState: 0,
    paused: true,
    playbackRate: 1,
    defaultPlaybackRate: 1,
    play: async () => {
      playCalls += 1;
      el.paused = false;
    },
    getPlayCalls: () => playCalls,
    ...overrides,
  };
  return el;
}

describe("WatchPlayerController + WatchHistorySyncController integrated lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reproduces and fixes the exact audit sequence: /watch/vid-1?t=45 (DB duration=200) seeks to 45 on metadata load", () => {
    const writes: Array<{ id: string; progress: number; isInitial: boolean }> = [];
    const historySync = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, isInitial: meta.isInitial }),
    });
    const controller = new WatchPlayerController({
      historySync,
      loadPrefs: () => ({ defaultSpeed: "1.25", autoplayNext: true }),
    });

    const videoEl = createFakeVideoElement({ readyState: 0, duration: 200, currentTime: 0 });
    const video = { publicId: "vid-1", durationSeconds: 200 };

    // 1. Authenticated WatchPage mounts and videoQuery resolves while readyState === 0
    controller.setVideo("vid-1");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      isAuthenticated: true,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });

    // History persisted 45, but actual playback has NOT advanced yet
    expect(writes).toEqual([{ id: "vid-1", progress: 45, isInitial: true }]);
    expect(controller.hasPlaybackProgressed()).toBe(false);

    // 2. onLoadedMetadata fires later -> MUST seek videoEl.currentTime to 45 and apply speed 1.25
    videoEl.readyState = 1;
    const result = controller.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });

    expect(result).toEqual({ appliedSpeed: true, seekedTo: 45, attemptedAutoplay: false });
    expect(videoEl.currentTime).toBe(45);
    expect(videoEl.playbackRate).toBe(1.25);

    // 3. Repeated identical ?t=45 must NOT trigger a second seek or history write
    const repeat = controller.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(repeat).toEqual({ appliedSpeed: false, seekedTo: null, attemptedAutoplay: false });
    expect(writes).toHaveLength(1);
    historySync.dispose();
  });

  it("handles same-video transition ?t=30 -> ?t=80 before metadata loads and refuses older offsets after genuine playback", () => {
    const writes: Array<{ id: string; progress: number }> = [];
    const historySync = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress) => writes.push({ id, progress }),
    });
    const controller = new WatchPlayerController({
      historySync,
      loadPrefs: () => ({ defaultSpeed: "1", autoplayNext: true }),
    });

    const videoEl = createFakeVideoElement({ readyState: 0, duration: 200, currentTime: 0 });
    const video = { publicId: "vid-1", durationSeconds: 200 };

    // Initial open at ?t=30 before metadata loads
    controller.setVideo("vid-1");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      isAuthenticated: true,
      requestedResumeSeconds: 30,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });

    // Same video transitions to ?t=80 while metadata is still loading (readyState === 0)
    controller.syncLifecycle({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      isAuthenticated: true,
      requestedResumeSeconds: 80,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(writes).toEqual([
      { id: "vid-1", progress: 30 },
      { id: "vid-1", progress: 80 },
    ]);

    // Metadata now finishes loading -> MUST seek to 80
    videoEl.readyState = 1;
    const res = controller.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      requestedResumeSeconds: 80,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(res.seekedTo).toBe(80);
    expect(videoEl.currentTime).toBe(80);

    // Genuine playback advances to 120s (and user also changes speed manually mid-video to 1.5x)
    videoEl.paused = false;
    videoEl.currentTime = 120;
    videoEl.playbackRate = 1.5;
    controller.observeTimeUpdate("vid-1", videoEl);
    vi.advanceTimersByTime(13_000);
    controller.syncPlaybackProgress({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      isAuthenticated: true,
    });
    expect(writes.map((w) => w.progress)).toEqual([30, 80, 120]);

    // Older URL offset (?t=50) arrives -> must NOT move currentTime backwards or overwrite history 120
    controller.syncLifecycle({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      isAuthenticated: true,
      requestedResumeSeconds: 50,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(videoEl.currentTime).toBe(120);
    expect(videoEl.playbackRate).toBe(1.5); // manual speed preserved
    expect(writes.map((w) => w.progress)).toEqual([30, 80, 120]);

    // Removing ?t= leaves playback at 120 without seeking or resetting history
    controller.syncLifecycle({
      activeRoutePublicId: "vid-1",
      video,
      videoEl,
      isAuthenticated: true,
      requestedResumeSeconds: null,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(videoEl.currentTime).toBe(120);
    expect(writes.map((w) => w.progress)).toEqual([30, 80, 120]);

    // Switching to another video resets all per-video tracking completely
    const video2El = createFakeVideoElement({ readyState: 1, duration: 150, currentTime: 0 });
    controller.setVideo("vid-2");
    expect(controller.hasPlaybackProgressed()).toBe(false);
    controller.syncLifecycle({
      activeRoutePublicId: "vid-2",
      video: { publicId: "vid-2", durationSeconds: 150 },
      videoEl: video2El,
      isAuthenticated: true,
      requestedResumeSeconds: 15,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(video2El.currentTime).toBe(15);
    expect(writes[writes.length - 1]).toEqual({ id: "vid-2", progress: 15 });
    historySync.dispose();
  });

  it("prevents duplicate initial writes when DB duration is 0 and metadata is already ready synchronously", () => {
    const writes: Array<{ id: string; progress: number; isInitial: boolean }> = [];
    const historySync = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, isInitial: meta.isInitial }),
    });
    const controller = new WatchPlayerController({
      historySync,
      loadPrefs: () => ({ defaultSpeed: "1", autoplayNext: true }),
    });

    // Cached video element already has readyState=1 and duration=200 even though DB durationSeconds=0
    const cachedEl = createFakeVideoElement({ readyState: 1, duration: 200, currentTime: 0 });
    controller.setVideo("vid-cached");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-cached",
      video: { publicId: "vid-cached", durationSeconds: 0 },
      videoEl: cachedEl,
      isAuthenticated: true,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });

    // Single initial write at validated 45, seeked to 45, zero duplicate syncResumeParam call
    expect(writes).toEqual([{ id: "vid-cached", progress: 45, isInitial: true }]);
    expect(cachedEl.currentTime).toBe(45);

    // Same lifecycle check when readyState=0 on DB durationSeconds=0 and metadata arrives later:
    const uncachedEl = createFakeVideoElement({ readyState: 0, duration: Number.NaN, currentTime: 0 });
    controller.setVideo("vid-uncached");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-uncached",
      video: { publicId: "vid-uncached", durationSeconds: 0 },
      videoEl: uncachedEl,
      isAuthenticated: true,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({ id: "vid-uncached", progress: 0, isInitial: true });

    // Metadata finishes loading with ?t=45 unchanged -> seeks to 45 without firing duplicate write
    uncachedEl.readyState = 1;
    uncachedEl.duration = 200;
    controller.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: "vid-uncached",
      video: { publicId: "vid-uncached", durationSeconds: 0 },
      videoEl: uncachedEl,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    controller.syncLifecycle({
      activeRoutePublicId: "vid-uncached",
      video: { publicId: "vid-uncached", durationSeconds: 0 },
      videoEl: uncachedEl,
      isAuthenticated: true,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(uncachedEl.currentTime).toBe(45);
    expect(writes).toHaveLength(2);

    // Later genuine playback still updates normally
    vi.advanceTimersByTime(13_000);
    uncachedEl.currentTime = 60;
    controller.syncPlaybackProgress({
      activeRoutePublicId: "vid-uncached",
      video: { publicId: "vid-uncached", durationSeconds: 0 },
      videoEl: uncachedEl,
      isAuthenticated: true,
    });
    expect(writes).toHaveLength(3);
    expect(writes[2]).toEqual({ id: "vid-uncached", progress: 60, isInitial: false });
    historySync.dispose();
  });

  it("validates playlist identity before autoplay and finishes cleanly on mismatch, missing queue, disabled pref, or final item", () => {
    const historySync = new WatchHistorySyncController({
      onSync: () => {},
    });
    let autoplayEnabled = true;
    const controller = new WatchPlayerController({
      historySync,
      loadPrefs: () => ({ defaultSpeed: "1", autoplayNext: autoplayEnabled }),
    });

    const queue = {
      publicId: "pl-1",
      items: [{ video: { publicId: "v1" } }, { video: { publicId: "v2" } }],
    };

    // Valid playlist identity & membership -> advances
    expect(
      controller.resolveAutoplayNextHref({
        videoPublicId: "v1",
        requestedPlaylistPublicId: "pl-1",
        playlistQueue: queue,
      })
    ).toBe("/watch/v2?list=pl-1&autoplay=1");

    // Mismatched playlist ID -> refuses autoplay
    expect(
      controller.resolveAutoplayNextHref({
        videoPublicId: "v1",
        requestedPlaylistPublicId: "pl-other",
        playlistQueue: queue,
      })
    ).toBeNull();

    // Missing queue data -> refuses autoplay
    expect(
      controller.resolveAutoplayNextHref({
        videoPublicId: "v1",
        requestedPlaylistPublicId: "pl-1",
        playlistQueue: null,
      })
    ).toBeNull();

    // Video does not belong to active playlist -> refuses autoplay
    expect(
      controller.resolveAutoplayNextHref({
        videoPublicId: "v-foreign",
        requestedPlaylistPublicId: "pl-1",
        playlistQueue: queue,
      })
    ).toBeNull();

    // Final item in playlist -> finishes normally
    expect(
      controller.resolveAutoplayNextHref({
        videoPublicId: "v2",
        requestedPlaylistPublicId: "pl-1",
        playlistQueue: queue,
      })
    ).toBeNull();

    // Disabled autoplay preference -> finishes normally
    autoplayEnabled = false;
    expect(
      controller.resolveAutoplayNextHref({
        videoPublicId: "v1",
        requestedPlaylistPublicId: "pl-1",
        playlistQueue: queue,
      })
    ).toBeNull();
  });

  it("protects manual chapter/citation seeks before and after metadata load without breaking initial ?t= resume", () => {
    const writes: Array<{ id: string; progress: number; isInitial: boolean }> = [];
    const historySync = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, isInitial: meta.isInitial }),
    });
    const controller = new WatchPlayerController({
      historySync,
      loadPrefs: () => ({ defaultSpeed: "1.25", autoplayNext: false }),
    });

    // 1. Control: initial ?t=60 with no manual seek -> seeks to 60 on metadata load
    const elControl = createFakeVideoElement({ readyState: 0, duration: 200, currentTime: 0 });
    controller.setVideo("vid-control");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-control",
      video: { publicId: "vid-control", durationSeconds: 200 },
      videoEl: elControl,
      isAuthenticated: true,
      requestedResumeSeconds: 60,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    elControl.readyState = 1;
    const controlMeta = controller.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: "vid-control",
      video: { publicId: "vid-control", durationSeconds: 200 },
      videoEl: elControl,
      requestedResumeSeconds: 60,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(controlMeta.seekedTo).toBe(60);
    expect(elControl.currentTime).toBe(60);

    // 2. Manual seek earlier than ?t=60 before metadata loads (readyState === 0)
    const elEarly = createFakeVideoElement({ readyState: 0, duration: 200, currentTime: 0 });
    controller.setVideo("vid-early");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-early",
      video: { publicId: "vid-early", durationSeconds: 200 },
      videoEl: elEarly,
      isAuthenticated: true,
      requestedResumeSeconds: 60,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    // User clicks chapter at 10s while readyState === 0 (browser might ignore pre-metadata currentTime)
    controller.recordManualSeek("vid-early", 10, 0);
    elEarly.currentTime = 0; // simulate browser resetting currentTime until metadata loads
    elEarly.readyState = 1;
    const earlyMeta = controller.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: "vid-early",
      video: { publicId: "vid-early", durationSeconds: 200 },
      videoEl: elEarly,
      requestedResumeSeconds: 60,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(earlyMeta.appliedSpeed).toBe(true);
    expect(earlyMeta.seekedTo).toBe(10);
    expect(elEarly.currentTime).toBe(10);
    expect(elEarly.playbackRate).toBe(1.25);

    // 3. Manual seek later than ?t=45 before metadata loads (readyState === 0)
    const elLate = createFakeVideoElement({ readyState: 0, duration: 200, currentTime: 0 });
    controller.setVideo("vid-late");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-late",
      video: { publicId: "vid-late", durationSeconds: 200 },
      videoEl: elLate,
      isAuthenticated: true,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    controller.recordManualSeek("vid-late", 95, 0);
    elLate.readyState = 1;
    const lateMeta = controller.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: "vid-late",
      video: { publicId: "vid-late", durationSeconds: 200 },
      videoEl: elLate,
      requestedResumeSeconds: 45,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(lateMeta.seekedTo).toBe(95);
    expect(elLate.currentTime).toBe(95);

    // 4. Manual seek after metadata loads preserves position across subsequent syncLifecycle calls
    const elAfter = createFakeVideoElement({ readyState: 1, duration: 200, currentTime: 0 });
    controller.setVideo("vid-after");
    controller.syncLifecycle({
      activeRoutePublicId: "vid-after",
      video: { publicId: "vid-after", durationSeconds: 200 },
      videoEl: elAfter,
      isAuthenticated: true,
      requestedResumeSeconds: 50,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(elAfter.currentTime).toBe(50);

    // User jumps manually backward to 15s and syncs progress
    elAfter.currentTime = 15;
    controller.recordManualSeek("vid-after", 15, elAfter.readyState);
    vi.advanceTimersByTime(13_000);
    controller.syncPlaybackProgress({
      activeRoutePublicId: "vid-after",
      video: { publicId: "vid-after", durationSeconds: 200 },
      videoEl: elAfter,
      isAuthenticated: true,
    });
    controller.syncLifecycle({
      activeRoutePublicId: "vid-after",
      video: { publicId: "vid-after", durationSeconds: 200 },
      videoEl: elAfter,
      isAuthenticated: true,
      requestedResumeSeconds: 50,
      playlistPublicId: "",
      autoplayOnLoad: false,
    });
    expect(elAfter.currentTime).toBe(15);
    expect(writes[writes.length - 1]).toEqual({ id: "vid-after", progress: 15, isInitial: false });
    historySync.dispose();
  });
});
