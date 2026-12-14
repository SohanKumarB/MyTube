export interface HeartbeatResponse {
  accepted?: boolean;
  reason?: string;
}

export interface PlaybackTelemetryOptions {
  intervalMs?: number;
  maxRecoveryAttempts?: number;
  maxStartFailures?: number;
  nowMs?: () => number;
  getPositionSeconds?: () => number;
  startSession: (publicId: string) => Promise<{
    sessionToken: string;
    heartbeatIntervalSeconds: number;
  }>;
  sendHeartbeat: (payload: {
    sessionToken: string;
    seq: number;
    playbackState: "playing";
    positionSeconds?: number;
  }) => Promise<HeartbeatResponse | void | unknown>;
}

/**
 * Accumulates only active, visible, non-buffering playback time before
 * requesting server-validated watch-time heartbeats, recovering cleanly from
 * expired/evicted server sessions and stopping on video errors.
 */
export class PlaybackTelemetryController {
  private readonly intervalMs: number;
  private readonly maxRecoveryAttempts: number;
  private readonly maxStartFailures: number;
  private readonly nowMs: () => number;
  private readonly getPositionSeconds: () => number;
  private readonly startSessionFn: PlaybackTelemetryOptions["startSession"];
  private readonly sendHeartbeatFn: PlaybackTelemetryOptions["sendHeartbeat"];

  private currentVideoId: string | null = null;
  private generation = 0;
  private sessionToken: string | null = null;
  private startingSession = false;
  private seq = 0;
  private consecutiveRecoveries = 0;
  private consecutiveStartFailures = 0;
  private nextStartAllowedAtMs = 0;

  private isPlaying = false;
  private isBuffering = false;
  private isPageVisible = true;

  private accumulatedActiveMs = 0;
  private activeSegmentStartMs: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: PlaybackTelemetryOptions) {
    this.intervalMs = options.intervalMs ?? 15_000;
    this.maxRecoveryAttempts = options.maxRecoveryAttempts ?? 3;
    this.maxStartFailures = options.maxStartFailures ?? 3;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.getPositionSeconds = options.getPositionSeconds ?? (() => 0);
    this.startSessionFn = options.startSession;
    this.sendHeartbeatFn = options.sendHeartbeat;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private isEligibleToCount(): boolean {
    return (
      !this.disposed &&
      Boolean(this.currentVideoId) &&
      this.isPlaying &&
      !this.isBuffering &&
      this.isPageVisible
    );
  }

  private pauseActiveCounter(): void {
    if (this.activeSegmentStartMs !== null) {
      const elapsed = Math.max(0, this.nowMs() - this.activeSegmentStartMs);
      this.accumulatedActiveMs = Math.min(this.intervalMs, this.accumulatedActiveMs + elapsed);
      this.activeSegmentStartMs = null;
    }
    this.clearTimer();
  }

  private scheduleOrStart(): void {
    if (!this.isEligibleToCount() || !this.currentVideoId) {
      this.pauseActiveCounter();
      return;
    }

    if (!this.sessionToken) {
      if (this.startingSession) return;
      if (this.consecutiveStartFailures >= this.maxStartFailures) return;

      const now = this.nowMs();
      if (now < this.nextStartAllowedAtMs) {
        if (this.timer === null) {
          const retryDelayMs = Math.max(0, this.nextStartAllowedAtMs - now);
          const targetVideo = this.currentVideoId;
          const targetGen = this.generation;
          this.timer = setTimeout(() => {
            this.timer = null;
            if (
              this.disposed ||
              this.generation !== targetGen ||
              this.currentVideoId !== targetVideo ||
              !this.isEligibleToCount()
            ) {
              return;
            }
            this.scheduleOrStart();
          }, retryDelayMs);
        }
        return;
      }

      const targetVideo = this.currentVideoId;
      const targetGen = this.generation;
      this.startingSession = true;
      void this.startSessionFn(targetVideo)
        .then((res) => {
          this.startingSession = false;
          if (
            this.disposed ||
            this.generation !== targetGen ||
            this.currentVideoId !== targetVideo
          ) {
            return;
          }
          this.consecutiveStartFailures = 0;
          this.nextStartAllowedAtMs = 0;
          this.sessionToken = res.sessionToken;
          this.seq = 0;
          this.scheduleOrStart();
        })
        .catch(() => {
          this.startingSession = false;
          if (
            this.disposed ||
            this.generation !== targetGen ||
            this.currentVideoId !== targetVideo
          ) {
            return;
          }
          this.consecutiveStartFailures += 1;
          this.nextStartAllowedAtMs = this.nowMs() + this.intervalMs;
          if (this.consecutiveStartFailures < this.maxStartFailures && this.isEligibleToCount()) {
            this.scheduleOrStart();
          }
        });
      return;
    }

    if (this.timer !== null) return;

    this.activeSegmentStartMs = this.nowMs();
    const remainingMs = Math.max(0, this.intervalMs - this.accumulatedActiveMs);

    const targetVideo = this.currentVideoId;
    const targetGen = this.generation;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.activeSegmentStartMs = null;
      this.accumulatedActiveMs = 0;

      if (
        this.disposed ||
        this.generation !== targetGen ||
        this.currentVideoId !== targetVideo ||
        !this.isEligibleToCount() ||
        !this.sessionToken
      ) {
        return;
      }

      this.seq += 1;
      const nextSeq = this.seq;
      const token = this.sessionToken;
      const positionSeconds = Math.max(0, Math.floor(this.getPositionSeconds() || 0));

      void this.sendHeartbeatFn({
        sessionToken: token,
        seq: nextSeq,
        playbackState: "playing",
        positionSeconds,
      })
        .then((res) => {
          if (
            this.disposed ||
            this.generation !== targetGen ||
            this.currentVideoId !== targetVideo
          ) {
            return;
          }

          const hb = res && typeof res === "object" ? (res as HeartbeatResponse) : null;
          if (hb?.reason === "invalid_or_expired_session") {
            // Only reset if the token hasn't already been replaced by another cycle
            if (this.sessionToken === token) {
              this.sessionToken = null;
              this.seq = 0;
              this.consecutiveRecoveries += 1;
              if (
                this.consecutiveRecoveries <= this.maxRecoveryAttempts &&
                this.isEligibleToCount()
              ) {
                this.nextStartAllowedAtMs = 0;
                this.scheduleOrStart();
              } else {
                this.pauseActiveCounter();
              }
            }
            return;
          }

          if (hb?.accepted) {
            this.consecutiveRecoveries = 0;
            this.consecutiveStartFailures = 0;
          }
        })
        .catch(() => {
          // Telemetry errors must never disrupt video playback
        });

      this.scheduleOrStart();
    }, remainingMs);
  }

  setVideo(publicId: string | null): void {
    if (this.currentVideoId === publicId) return;
    this.generation += 1;
    this.clearTimer();
    this.currentVideoId = publicId;
    this.sessionToken = null;
    this.startingSession = false;
    this.seq = 0;
    this.consecutiveRecoveries = 0;
    this.consecutiveStartFailures = 0;
    this.nextStartAllowedAtMs = 0;
    this.isPlaying = false;
    this.isBuffering = false;
    this.accumulatedActiveMs = 0;
    this.activeSegmentStartMs = null;
  }

  setPlaying(playing: boolean): void {
    if (this.isPlaying === playing) return;
    this.isPlaying = playing;
    if (playing) {
      this.isBuffering = false;
      this.consecutiveStartFailures = 0;
      this.scheduleOrStart();
    } else {
      this.pauseActiveCounter();
    }
  }

  handleEnded(): void {
    this.isPlaying = false;
    this.isBuffering = false;
    this.pauseActiveCounter();
    this.accumulatedActiveMs = 0;
  }

  handleError(): void {
    this.isPlaying = false;
    this.isBuffering = false;
    this.pauseActiveCounter();
    this.accumulatedActiveMs = 0;
  }

  setBuffering(buffering: boolean): void {
    if (this.isBuffering === buffering) return;
    this.isBuffering = buffering;
    if (buffering) {
      this.pauseActiveCounter();
    } else {
      this.scheduleOrStart();
    }
  }

  setPageVisible(visible: boolean): void {
    if (this.isPageVisible === visible) return;
    this.isPageVisible = visible;
    if (visible) {
      this.scheduleOrStart();
    } else {
      this.pauseActiveCounter();
    }
  }

  hasActiveTimer(): boolean {
    return this.timer !== null;
  }

  getAccumulatedActiveMs(): number {
    return this.accumulatedActiveMs;
  }

  getSessionToken(): string | null {
    return this.sessionToken;
  }

  getSeq(): number {
    return this.seq;
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.clearTimer();
    this.activeSegmentStartMs = null;
  }
}
