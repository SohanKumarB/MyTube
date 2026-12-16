import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WatchHistorySyncController } from "./watchHistorySync";

describe("WatchHistorySyncController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("records initial page load once and skips duplicate zero-progress write on initial play", () => {
    const writes: Array<{ id: string; progress: number; isFinal: boolean; isInitial: boolean }> = [];
    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, ...meta }),
    });

    controller.setVideo("vid-1");
    expect(controller.recordInitialOpen("vid-1")).toBe(true);
    expect(controller.recordInitialOpen("vid-1")).toBe(false);

    // Clicking play right away at currentTime = 0 must not trigger a duplicate DB write
    expect(controller.syncProgress("vid-1", 0)).toBe("skipped_duplicate_initial");
    expect(writes).toEqual([{ id: "vid-1", progress: 0, isFinal: false, isInitial: true }]);
    controller.dispose();
  });

  it("throttles rapid play/pause progress updates to >=12s intervals and flushes latest progress", () => {
    const writes: Array<{ id: string; progress: number; isFinal: boolean }> = [];
    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, isFinal: meta.isFinal }),
    });

    controller.setVideo("vid-2");
    controller.recordInitialOpen("vid-2");

    // 4s later user pauses at 4s -> throttled
    vi.advanceTimersByTime(4_000);
    expect(controller.syncProgress("vid-2", 4)).toBe("throttled");
    // 3s later user seeks/pauses at 22s -> still throttled, updates pending progress to 22s
    vi.advanceTimersByTime(3_000);
    expect(controller.syncProgress("vid-2", 22)).toBe("throttled");
    expect(writes).toHaveLength(1);

    // Remaining 5s passes (total 12s since initial write) -> flushes once with latest progress (22s)
    vi.advanceTimersByTime(5_000);
    expect(writes).toEqual([
      { id: "vid-2", progress: 0, isFinal: false },
      { id: "vid-2", progress: 22, isFinal: false },
    ]);

    // After another 13s, direct write happens immediately without waiting
    vi.advanceTimersByTime(13_000);
    expect(controller.syncProgress("vid-2", 35)).toBe("sent");
    expect(writes).toHaveLength(3);
    controller.dispose();
  });

  it("always allows a final progress write on playback end and cancels pending timers", () => {
    const writes: Array<{ id: string; progress: number; isFinal: boolean }> = [];
    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, isFinal: meta.isFinal }),
    });

    controller.setVideo("vid-3");
    controller.recordInitialOpen("vid-3");

    vi.advanceTimersByTime(2_000);
    expect(controller.syncProgress("vid-3", 15)).toBe("throttled");
    expect(controller.hasPendingTimer()).toBe(true);

    // Video finishes at 120s before throttle window expires -> immediate final flush
    vi.advanceTimersByTime(1_000);
    expect(controller.syncProgress("vid-3", 120, { force: true })).toBe("sent");
    expect(controller.hasPendingTimer()).toBe(false);
    expect(writes).toEqual([
      { id: "vid-3", progress: 0, isFinal: false },
      { id: "vid-3", progress: 120, isFinal: true },
    ]);

    // Advancing past original throttle window must not replay old 15s progress
    vi.advanceTimersByTime(20_000);
    expect(writes).toHaveLength(2);
    controller.dispose();
  });

  it("cancels pending timers and ignores stale writes when switching videos or unmounting", () => {
    const writes: Array<{ id: string; progress: number }> = [];
    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress) => writes.push({ id, progress }),
    });

    controller.setVideo("vid-a");
    controller.recordInitialOpen("vid-a");
    vi.advanceTimersByTime(3_000);
    expect(controller.syncProgress("vid-a", 18)).toBe("throttled");
    expect(controller.hasPendingTimer()).toBe(true);

    // Switching to vid-b cancels vid-a's timer
    controller.setVideo("vid-b");
    expect(controller.hasPendingTimer()).toBe(false);
    expect(controller.syncProgress("vid-a", 25)).toBe("ignored");

    controller.recordInitialOpen("vid-b");
    vi.advanceTimersByTime(2_000);
    expect(controller.syncProgress("vid-b", 40)).toBe("throttled");

    // Unmount/dispose cancels vid-b's pending timer
    controller.dispose();
    expect(controller.hasPendingTimer()).toBe(false);
    vi.advanceTimersByTime(20_000);
    expect(writes).toEqual([
      { id: "vid-a", progress: 0 },
      { id: "vid-b", progress: 0 },
    ]);
  });

  it("preserves initial resume offset without duplicating a write at the resumed position", () => {
    const writes: Array<{ id: string; progress: number; isInitial: boolean }> = [];
    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, isInitial: meta.isInitial }),
    });

    controller.setVideo("vid-resume");
    expect(controller.recordInitialOpen("vid-resume", 42)).toBe(true);
    expect(controller.syncProgress("vid-resume", 42)).toBe("skipped_unchanged");
    expect(writes).toEqual([{ id: "vid-resume", progress: 42, isInitial: true }]);
    controller.dispose();
  });

  it("handles same-video resume transitions cleanly without overwriting newer playback or leaking across videos", () => {
    const writes: Array<{ id: string; progress: number; isInitial: boolean }> = [];
    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress, meta) => writes.push({ id, progress, isInitial: meta.isInitial }),
    });

    // 1. Open same video with initial ?t=30 -> synced once
    controller.setVideo("vid-same");
    expect(controller.recordInitialOpen("vid-same", 30, 30)).toBe(true);
    expect(writes).toEqual([{ id: "vid-same", progress: 30, isInitial: true }]);

    // 2. Repeated identical resume parameter -> no duplicate write or seek
    expect(controller.syncResumeParam("vid-same", 30)).toEqual({
      shouldSeek: false,
      seekSeconds: null,
      syncResult: "skipped_unchanged",
    });
    expect(writes).toHaveLength(1);

    // 3. Same video, changed newer resume parameter (?t=95 > 30) -> seeks & syncs
    expect(controller.syncResumeParam("vid-same", 95)).toEqual({
      shouldSeek: true,
      seekSeconds: 95,
      syncResult: "sent",
    });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({ id: "vid-same", progress: 95, isInitial: false });

    // 4. Same video, removed resume parameter (null) -> no seek, no write
    expect(controller.syncResumeParam("vid-same", null)).toEqual({
      shouldSeek: false,
      seekSeconds: null,
      syncResult: "ignored",
    });
    expect(writes).toHaveLength(2);

    // 5. Playback advances to 140s -> newer playback takes precedence over an older resume URL (?t=50)
    vi.advanceTimersByTime(13_000);
    expect(controller.syncProgress("vid-same", 140)).toBe("sent");
    expect(controller.syncResumeParam("vid-same", 50)).toEqual({
      shouldSeek: false,
      seekSeconds: null,
      syncResult: "skipped_unchanged",
    });
    expect(writes.map((w) => w.progress)).toEqual([30, 95, 140]);

    // 6. Navigating to a different video resets resume/playback state completely
    controller.setVideo("vid-other");
    expect(controller.hasObservedPlayback("vid-other")).toBe(false);
    expect(controller.getMaxPlaybackProgress("vid-other")).toBe(0);
    expect(controller.recordInitialOpen("vid-other", 15, 15)).toBe(true);
    expect(controller.syncResumeParam("vid-other", 50)).toEqual({
      shouldSeek: true,
      seekSeconds: 50,
      syncResult: "sent",
    });
    expect(writes.map((w) => `${w.id}:${w.progress}`)).toEqual([
      "vid-same:30",
      "vid-same:95",
      "vid-same:140",
      "vid-other:15",
      "vid-other:50",
    ]);

    controller.dispose();
  });

  it("allows normal playback progress writes after initial open at 0 for unknown-duration videos", () => {
    const writes: Array<{ id: string; progress: number }> = [];
    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (id, progress) => writes.push({ id, progress }),
    });

    controller.setVideo("vid-unknown-dur");
    expect(controller.recordInitialOpen("vid-unknown-dur", 0, null)).toBe(true);
    vi.advanceTimersByTime(13_000);
    expect(controller.syncProgress("vid-unknown-dur", 64)).toBe("sent");
    expect(writes).toEqual([
      { id: "vid-unknown-dur", progress: 0 },
      { id: "vid-unknown-dur", progress: 64 },
    ]);
    controller.dispose();
  });

  it("serializes async writes per video, coalesces queued updates, preserves final flush, and recovers from errors", async () => {
    const started: string[] = [];
    const committed: Array<{ id: string; progress: number; isFinal: boolean }> = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;

    const controller = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: async (id, progress, meta) => {
        callCount += 1;
        started.push(`${id}:${progress}`);
        if (callCount === 1) {
          await firstGate;
          // Simulate first request failing transiently -> queue must NOT stay stuck
          throw new Error("transient network timeout");
        }
        committed.push({ id, progress, isFinal: meta.isFinal });
      },
    });

    // 1. Initial write starts and blocks in flight
    controller.setVideo("vid-async");
    controller.recordInitialOpen("vid-async", 10, 10);
    expect(started).toEqual(["vid-async:10"]);

    // 2. Newer progress writes occur while first request is still in-flight
    vi.advanceTimersByTime(13_000);
    controller.syncProgress("vid-async", 55);
    controller.syncProgress("vid-async", 125, { force: true });

    // Second request must NOT have started until the first settles
    expect(started).toEqual(["vid-async:10"]);

    // 3. Another video must NOT be blocked by vid-async's slow in-flight write
    controller.setVideo("vid-other");
    controller.recordInitialOpen("vid-other", 5, 5);
    expect(started).toEqual(["vid-async:10", "vid-other:5"]);

    // 4. First request rejects -> final coalesced write (125, isFinal: true) still flushes cleanly
    releaseFirst();
    await controller.flushPendingWrites();

    expect(started).toEqual(["vid-async:10", "vid-other:5", "vid-async:125"]);
    expect(committed).toContainEqual({ id: "vid-other", progress: 5, isFinal: false });
    expect(committed).toContainEqual({ id: "vid-async", progress: 125, isFinal: true });
    controller.dispose();
  });
});
