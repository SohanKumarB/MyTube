export type WatchHistorySyncResult =
  | "sent"
  | "throttled"
  | "skipped_duplicate_initial"
  | "skipped_unchanged"
  | "ignored";

export interface WatchHistorySyncOptions {
  throttleMs?: number;
  nowMs?: () => number;
  onSync: (videoPublicId: string, progressSeconds: number, opts: { isFinal: boolean; isInitial: boolean }) => void;
}

/**
 * Coordinates WatchPage history writes so initial opens do not duplicate onPlay=0,
 * intermediate play/pause events are throttled, ended playback flushes immediately,
 * and video switches / unmounts cancel stale timers.
 */
export class WatchHistorySyncController {
  private readonly throttleMs: number;
  private readonly nowMs: () => number;
  private readonly onSync: WatchHistorySyncOptions["onSync"];

  private currentVideoId: string | null = null;
  private initialRecordedVideoId: string | null = null;
  private lastWriteAtMs: number | null = null;
  private lastWrittenProgress: number | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingVideoId: string | null = null;
  private pendingProgress: number | null = null;
  private disposed = false;

  constructor(options: WatchHistorySyncOptions) {
    this.throttleMs = options.throttleMs ?? 12_000;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.onSync = options.onSync;
  }

  private clearPendingTimer(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.pendingVideoId = null;
    this.pendingProgress = null;
  }

  setVideo(publicId: string | null): void {
    if (this.currentVideoId === publicId) return;
    this.clearPendingTimer();
    this.currentVideoId = publicId;
    this.initialRecordedVideoId = null;
    this.lastWriteAtMs = null;
    this.lastWrittenProgress = null;
  }

  recordInitialOpen(publicId: string): boolean {
    if (this.disposed || !publicId) return false;
    if (this.currentVideoId !== publicId) {
      this.setVideo(publicId);
    }
    if (this.initialRecordedVideoId === publicId) {
      return false;
    }

    this.initialRecordedVideoId = publicId;
    this.lastWriteAtMs = this.nowMs();
    this.lastWrittenProgress = 0;
    this.onSync(publicId, 0, { isFinal: false, isInitial: true });
    return true;
  }

  syncProgress(
    publicId: string,
    progressSeconds: number,
    options: { force?: boolean } = {}
  ): WatchHistorySyncResult {
    if (this.disposed || !publicId || this.currentVideoId !== publicId) {
      return "ignored";
    }

    const cleanProgress = Number.isFinite(progressSeconds)
      ? Math.max(0, Math.floor(progressSeconds))
      : 0;
    const isFinal = Boolean(options.force);

    if (!isFinal && cleanProgress === 0 && this.initialRecordedVideoId === publicId) {
      return "skipped_duplicate_initial";
    }

    if (isFinal) {
      this.clearPendingTimer();
      this.lastWriteAtMs = this.nowMs();
      this.lastWrittenProgress = cleanProgress;
      this.onSync(publicId, cleanProgress, { isFinal: true, isInitial: false });
      return "sent";
    }

    if (this.lastWrittenProgress === cleanProgress) {
      return "skipped_unchanged";
    }

    const now = this.nowMs();
    const elapsed = this.lastWriteAtMs === null ? Infinity : now - this.lastWriteAtMs;

    if (elapsed >= this.throttleMs) {
      this.clearPendingTimer();
      this.lastWriteAtMs = now;
      this.lastWrittenProgress = cleanProgress;
      this.onSync(publicId, cleanProgress, { isFinal: false, isInitial: false });
      return "sent";
    }

    const remainingMs = Math.max(0, this.throttleMs - elapsed);
    this.pendingVideoId = publicId;
    this.pendingProgress = cleanProgress;

    if (this.pendingTimer === null) {
      this.pendingTimer = setTimeout(() => {
        const targetVideo = this.pendingVideoId;
        const targetProgress = this.pendingProgress;
        this.clearPendingTimer();

        if (
          this.disposed ||
          !targetVideo ||
          targetVideo !== this.currentVideoId ||
          targetProgress === null ||
          targetProgress === this.lastWrittenProgress
        ) {
          return;
        }

        this.lastWriteAtMs = this.nowMs();
        this.lastWrittenProgress = targetProgress;
        this.onSync(targetVideo, targetProgress, { isFinal: false, isInitial: false });
      }, remainingMs);
    }

    return "throttled";
  }

  hasPendingTimer(): boolean {
    return this.pendingTimer !== null;
  }

  dispose(): void {
    this.disposed = true;
    this.clearPendingTimer();
  }
}
