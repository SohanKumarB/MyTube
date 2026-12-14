import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaybackTelemetryController } from "./playbackHeartbeat";

describe("PlaybackTelemetryController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("accumulates only active, visible, non-buffering playback intervals and emits sequential heartbeats", async () => {
    const started: string[] = [];
    const heartbeats: Array<{ sessionToken: string; seq: number; playbackState: string; positionSeconds?: number }> = [];
    let currentPos = 0;

    const ctrl = new PlaybackTelemetryController({
      intervalMs: 15_000,
      getPositionSeconds: () => currentPos,
      startSession: async (publicId) => {
        started.push(publicId);
        return { sessionToken: `tok_${publicId}`, heartbeatIntervalSeconds: 15 };
      },
      sendHeartbeat: async (payload) => {
        heartbeats.push(payload);
      },
    });

    ctrl.setVideo("vid-1");
    ctrl.setPlaying(true);

    // Let async startSession promise resolve
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual(["vid-1"]);

    // Play 6s, then pause for 30s -> must NOT emit heartbeat while paused
    currentPos = 6;
    vi.advanceTimersByTime(6_000);
    ctrl.setPlaying(false);
    vi.advanceTimersByTime(30_000);
    expect(heartbeats).toHaveLength(0);

    // Resume playing for 4s, then buffer for 20s -> still only 10s active total
    ctrl.setPlaying(true);
    currentPos = 10;
    vi.advanceTimersByTime(4_000);
    ctrl.setBuffering(true);
    vi.advanceTimersByTime(20_000);
    expect(heartbeats).toHaveLength(0);

    // Finish buffering, hide tab for 25s, then return -> still 10s active
    ctrl.setBuffering(false);
    ctrl.setPageVisible(false);
    vi.advanceTimersByTime(25_000);
    expect(heartbeats).toHaveLength(0);

    // Return tab visible and play remaining 5s -> emits seq 1
    ctrl.setPageVisible(true);
    currentPos = 15;
    vi.advanceTimersByTime(5_000);
    await Promise.resolve();
    expect(heartbeats).toEqual([
      { sessionToken: "tok_vid-1", seq: 1, playbackState: "playing", positionSeconds: 15 },
    ]);

    // Play another 15s -> emits seq 2
    currentPos = 30;
    vi.advanceTimersByTime(15_000);
    await Promise.resolve();
    expect(heartbeats).toHaveLength(2);
    expect(heartbeats[1]?.seq).toBe(2);

    // Ended stops timer cleanly
    ctrl.handleEnded();
    expect(ctrl.hasActiveTimer()).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(heartbeats).toHaveLength(2);

    ctrl.dispose();
  });

  it("ignores stale startSession responses and clears timers on video switch and dispose", async () => {
    let resolveFirst!: (val: { sessionToken: string; heartbeatIntervalSeconds: number }) => void;
    const heartbeats: unknown[] = [];

    const ctrl = new PlaybackTelemetryController({
      intervalMs: 15_000,
      startSession: () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      sendHeartbeat: async (payload) => {
        heartbeats.push(payload);
      },
    });

    ctrl.setVideo("vid-old");
    ctrl.setPlaying(true);

    // Switch to another video before vid-old's startSession resolves
    ctrl.setVideo("vid-new");
    resolveFirst({ sessionToken: "tok_old", heartbeatIntervalSeconds: 15 });
    await Promise.resolve();
    await Promise.resolve();

    vi.advanceTimersByTime(30_000);
    expect(heartbeats).toHaveLength(0);
    expect(ctrl.hasActiveTimer()).toBe(false);

    ctrl.dispose();
  });
});
