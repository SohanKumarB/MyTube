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
});
