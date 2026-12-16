export type WatchHistorySyncResult =
  | "sent"
  | "throttled"
  | "skipped_duplicate_initial"
  | "skipped_unchanged"
  | "ignored";

export interface WatchHistorySyncMeta {
  isFinal: boolean;
  isInitial: boolean;
}

export interface WatchHistorySyncOptions {
  throttleMs?: number;
  nowMs?: () => number;
  onSync: (
    videoPublicId: string,
    progressSeconds: number,
    opts: WatchHistorySyncMeta
  ) => Promise<unknown> | void;
}

interface PendingSerializedWrite {
  progressSeconds: number;
  meta: WatchHistorySyncMeta;
}

/**
 * Coordinates WatchPage history writes so initial opens do not duplicate onPlay=0,
 * intermediate play/pause events are throttled, ended playback flushes immediately,
 * and async HTTP writes are serialized per video (preventing stale out-of-order overwrites).
 */
export class WatchHistorySyncController {
  private readonly throttleMs: number;
  private readonly nowMs: () => number;
  private readonly onSync: WatchHistorySyncOptions["onSync"];

  private currentVideoId: string | null = null;
  private initialRecordedVideoId: string | null = null;
  private lastWriteAtMs: number | null = null;
  private lastWrittenProgress: number | null = null;
  // Tracks genuine playback progress observed from the player — NEVER seeded by URL ?t= offsets.
  private maxPlaybackObservedProgress = 0;
  private hasPlaybackObserved = false;
  private lastResumeParamApplied: number | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingVideoId: string | null = null;
  private pendingProgress: number | null = null;
  private readonly inFlightByVideo = new Map<string, Promise<void>>();
  private readonly queuedByVideo = new Map<string, PendingSerializedWrite>();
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

  private enqueueWrite(
    videoPublicId: string,
    progressSeconds: number,
    meta: WatchHistorySyncMeta
  ): void {
    if (this.inFlightByVideo.has(videoPublicId)) {
      const existing = this.queuedByVideo.get(videoPublicId);
      // Coalesce queued writes to the latest entry while preserving any final flush flag.
      this.queuedByVideo.set(videoPublicId, {
        progressSeconds,
        meta: {
          isFinal: meta.isFinal || Boolean(existing?.meta.isFinal),
          isInitial: false,
        },
      });
      return;
    }

    const runChain = async (
      targetId: string,
      firstPromise: Promise<unknown>
    ): Promise<void> => {
      try {
        await firstPromise;
      } catch {
        // Caller handles error UI; queue keeps draining cleanly.
      }

      while (true) {
        const next = this.queuedByVideo.get(targetId);
        if (!next) break;
        this.queuedByVideo.delete(targetId);

        if ((this.disposed || this.currentVideoId !== targetId) && !next.meta.isFinal) {
          break;
        }

        try {
          const maybePromise = this.onSync(targetId, next.progressSeconds, next.meta);
          if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
            await maybePromise;
          }
        } catch {
          // Errors handled by caller; keep draining.
        }
      }

      this.inFlightByVideo.delete(targetId);
    };

    try {
      const firstResult = this.onSync(videoPublicId, progressSeconds, meta);
      if (firstResult && typeof (firstResult as Promise<unknown>).then === "function") {
        const chain = runChain(videoPublicId, firstResult as Promise<unknown>);
        this.inFlightByVideo.set(videoPublicId, chain);
      }
    } catch {
      // Synchronous onSync error must not leave queue blocked.
    }
  }

  async flushPendingWrites(videoPublicId?: string): Promise<void> {
    if (videoPublicId) {
      await this.inFlightByVideo.get(videoPublicId);
      return;
    }
    await Promise.all(Array.from(this.inFlightByVideo.values()));
  }

  setVideo(publicId: string | null): void {
    if (this.currentVideoId === publicId) return;
    const prevId = this.currentVideoId;
    if (prevId) {
      const queued = this.queuedByVideo.get(prevId);
      if (queued && !queued.meta.isFinal) {
        this.queuedByVideo.delete(prevId);
      }
    }
    this.clearPendingTimer();
    this.currentVideoId = publicId;
    this.initialRecordedVideoId = null;
    this.lastWriteAtMs = null;
    this.lastWrittenProgress = null;
    this.maxPlaybackObservedProgress = 0;
    this.hasPlaybackObserved = false;
    this.lastResumeParamApplied = null;
  }

  hasInitialRecord(publicId: string): boolean {
    return Boolean(publicId) && this.initialRecordedVideoId === publicId;
  }

  hasObservedPlayback(publicId: string): boolean {
    return Boolean(publicId) && this.currentVideoId === publicId && this.hasPlaybackObserved;
  }

  getMaxPlaybackProgress(publicId: string): number {
    if (!publicId || this.currentVideoId !== publicId || !this.hasPlaybackObserved) return 0;
    return this.maxPlaybackObservedProgress;
  }

  observePlaybackProgress(publicId: string, progressSeconds: number): void {
    if (this.disposed || !publicId || this.currentVideoId !== publicId) return;
    if (!Number.isFinite(progressSeconds) || progressSeconds <= 0) return;
    const clean = Math.floor(progressSeconds);
    if (clean > 0) {
      this.hasPlaybackObserved = true;
      if (clean > this.maxPlaybackObservedProgress) {
        this.maxPlaybackObservedProgress = clean;
      }
    }
  }

  recordInitialOpen(
    publicId: string,
    initialProgressSeconds = 0,
    requestedResumeSeconds: number | null = null
  ): boolean {
    if (this.disposed || !publicId) return false;
    if (this.currentVideoId !== publicId) {
      this.setVideo(publicId);
    }
    if (this.initialRecordedVideoId === publicId) {
      return false;
    }

    const cleanInitial =
      Number.isFinite(initialProgressSeconds) && initialProgressSeconds > 0
        ? Math.floor(initialProgressSeconds)
        : 0;

    this.initialRecordedVideoId = publicId;
    this.lastWriteAtMs = this.nowMs();
    this.lastWrittenProgress = cleanInitial;
    // NOTE: Do NOT mark hasPlaybackObserved or seed maxPlaybackObservedProgress here;
    // URL ?t= is only a requested starting offset, not actual playback progress.
    this.lastResumeParamApplied =
      typeof requestedResumeSeconds === "number" &&
      Number.isFinite(requestedResumeSeconds) &&
      requestedResumeSeconds > 0
        ? Math.floor(requestedResumeSeconds)
        : null;
    this.enqueueWrite(publicId, cleanInitial, { isFinal: false, isInitial: true });
    return true;
  }

  /**
   * Synchronizes same-video ?t= changes cleanly without overwriting newer actual playback
   * or issuing duplicate writes when the parameter is unchanged or removed.
   */
  syncResumeParam(
    publicId: string,
    validatedResumeSeconds: number | null
  ): { shouldSeek: boolean; seekSeconds: number | null; syncResult: WatchHistorySyncResult } {
    if (this.disposed || !publicId || this.currentVideoId !== publicId) {
      return { shouldSeek: false, seekSeconds: null, syncResult: "ignored" };
    }

    if (
      validatedResumeSeconds === null ||
      !Number.isFinite(validatedResumeSeconds) ||
      validatedResumeSeconds <= 0
    ) {
      this.lastResumeParamApplied = null;
      return { shouldSeek: false, seekSeconds: null, syncResult: "ignored" };
    }

    const cleanResume = Math.floor(validatedResumeSeconds);
    if (this.lastResumeParamApplied === cleanResume) {
      return { shouldSeek: false, seekSeconds: null, syncResult: "skipped_unchanged" };
    }
    this.lastResumeParamApplied = cleanResume;

    if (this.hasPlaybackObserved && this.maxPlaybackObservedProgress >= cleanResume) {
      return { shouldSeek: false, seekSeconds: null, syncResult: "skipped_unchanged" };
    }

    if (this.lastWrittenProgress === cleanResume) {
      return { shouldSeek: true, seekSeconds: cleanResume, syncResult: "skipped_unchanged" };
    }

    this.clearPendingTimer();
    this.lastWriteAtMs = this.nowMs();
    this.lastWrittenProgress = cleanResume;
    this.enqueueWrite(publicId, cleanResume, { isFinal: false, isInitial: false });
    return { shouldSeek: true, seekSeconds: cleanResume, syncResult: "sent" };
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

    if (cleanProgress > 0) {
      this.hasPlaybackObserved = true;
      this.maxPlaybackObservedProgress = Math.max(this.maxPlaybackObservedProgress, cleanProgress);
    }

    if (isFinal) {
      this.clearPendingTimer();
      this.lastWriteAtMs = this.nowMs();
      this.lastWrittenProgress = cleanProgress;
      this.enqueueWrite(publicId, cleanProgress, { isFinal: true, isInitial: false });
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
      this.enqueueWrite(publicId, cleanProgress, { isFinal: false, isInitial: false });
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

        if (targetProgress > 0) {
          this.hasPlaybackObserved = true;
          this.maxPlaybackObservedProgress = Math.max(
            this.maxPlaybackObservedProgress,
            targetProgress
          );
        }
        this.lastWriteAtMs = this.nowMs();
        this.lastWrittenProgress = targetProgress;
        this.enqueueWrite(targetVideo, targetProgress, { isFinal: false, isInitial: false });
      }, remainingMs);
    }

    return "throttled";
  }

  hasPendingTimer(): boolean {
    return this.pendingTimer !== null;
  }

  dispose(): void {
    this.disposed = true;
    for (const [vid, queued] of Array.from(this.queuedByVideo.entries())) {
      if (!queued.meta.isFinal) {
        this.queuedByVideo.delete(vid);
      }
    }
    this.clearPendingTimer();
  }
}
