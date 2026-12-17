import {
  buildWatchHref,
  findNextPlaylistItemPublicId,
  getPlaybackRateNumber,
  loadPlaybackPrefs,
  resolveInitialHistoryProgress,
  resolveSafeResumeTime,
  type PlaybackPrefs,
} from "./playbackPrefs";
import type { WatchHistorySyncController } from "./watchHistorySync";

export interface WatchVideoElementLike {
  currentTime: number;
  duration: number;
  readyState: number;
  paused: boolean;
  playbackRate: number;
  defaultPlaybackRate: number;
  play(): Promise<void>;
}

export interface WatchVideoMetadata {
  publicId: string;
  durationSeconds: number;
}

export interface WatchPlaylistQueue {
  publicId: string;
  items: ReadonlyArray<{ video: { publicId: string } }>;
}

/**
 * Coordinates WatchPage player initialization, metadata-gated resume seeking,
 * default speed application, genuine playback tracking, and playlist autoplay-next.
 * Kept framework-agnostic so both WatchPage and Vitest exercise the exact same logic.
 */
export class WatchPlayerController {
  private currentPublicId: string | null = null;
  private initializedHistoryForPublicId: string | null = null;
  private initialRequestedParamForPublicId: number | null = null;
  private appliedSpeedForVideo: string | null = null;
  private appliedResumeForKey: string | null = null;
  private appliedAutoplayForKey: string | null = null;
  private countedViewForPublicId: string | null = null;

  // Tracks ONLY genuine playback observed from the video element (never seeded by URL ?t=).
  private hasPlaybackAdvanced = false;
  private actualPlaybackSeconds = 0;
  private manualSeekForPublicId: string | null = null;
  private pendingPreMetadataSeekSeconds: number | null = null;

  private readonly historySync: WatchHistorySyncController;
  private readonly loadPrefs: () => PlaybackPrefs;

  constructor(options: {
    historySync: WatchHistorySyncController;
    loadPrefs?: () => PlaybackPrefs;
  }) {
    this.historySync = options.historySync;
    this.loadPrefs = options.loadPrefs ?? (() => loadPlaybackPrefs());
  }

  setVideo(publicId: string | null): void {
    if (this.currentPublicId === publicId) return;
    this.currentPublicId = publicId;
    this.initializedHistoryForPublicId = null;
    this.initialRequestedParamForPublicId = null;
    this.appliedSpeedForVideo = null;
    this.appliedResumeForKey = null;
    this.appliedAutoplayForKey = null;
    this.countedViewForPublicId = null;
    this.hasPlaybackAdvanced = false;
    this.actualPlaybackSeconds = 0;
    this.manualSeekForPublicId = null;
    this.pendingPreMetadataSeekSeconds = null;
    this.historySync.setVideo(publicId);
  }

  /**
   * Records an explicit user seek (chapter, citation, or transcript jump) so a delayed
   * initial ?t= resume on loadedmetadata cannot override the user's chosen timestamp.
   */
  recordManualSeek(publicId: string, soughtSeconds: number, readyState = 1): void {
    if (!publicId || typeof soughtSeconds !== "number" || !Number.isFinite(soughtSeconds)) {
      return;
    }
    if (this.currentPublicId !== publicId) {
      this.setVideo(publicId);
    }

    const cleanSeconds = Math.max(0, soughtSeconds);
    this.manualSeekForPublicId = publicId;
    this.pendingPreMetadataSeekSeconds = readyState < 1 ? cleanSeconds : null;

    const wholeSeconds = Math.floor(cleanSeconds);
    if (wholeSeconds > 0) {
      this.hasPlaybackAdvanced = true;
      if (wholeSeconds > this.actualPlaybackSeconds) {
        this.actualPlaybackSeconds = wholeSeconds;
      }
    }
  }

  hasPlaybackProgressed(): boolean {
    return this.hasPlaybackAdvanced;
  }

  getActualPlaybackSeconds(): number {
    return this.actualPlaybackSeconds;
  }

  observeTimeUpdate(publicId: string, videoEl: WatchVideoElementLike | null): void {
    if (!videoEl || !publicId || this.currentPublicId !== publicId || videoEl.paused) return;
    const raw = videoEl.currentTime;
    if (!Number.isFinite(raw) || raw <= 0) return;
    const secs = Math.floor(raw);
    if (secs > 0) {
      this.hasPlaybackAdvanced = true;
      if (secs > this.actualPlaybackSeconds) {
        this.actualPlaybackSeconds = secs;
      }
      this.historySync.observePlaybackProgress(publicId, secs);
    }
  }

  markViewCountedIfNeeded(publicId: string): boolean {
    if (!publicId || this.countedViewForPublicId === publicId) return false;
    this.countedViewForPublicId = publicId;
    return true;
  }

  applyPlayerSettingsFromMetadata(params: {
    activeRoutePublicId: string;
    video: WatchVideoMetadata | null | undefined;
    videoEl: WatchVideoElementLike | null;
    requestedResumeSeconds: number | null;
    playlistPublicId: string;
    autoplayOnLoad: boolean;
  }): { appliedSpeed: boolean; seekedTo: number | null; attemptedAutoplay: boolean } {
    const {
      activeRoutePublicId,
      video,
      videoEl,
      requestedResumeSeconds,
      playlistPublicId,
      autoplayOnLoad,
    } = params;

    if (!videoEl || !video || video.publicId !== activeRoutePublicId) {
      return { appliedSpeed: false, seekedTo: null, attemptedAutoplay: false };
    }
    if (this.currentPublicId !== activeRoutePublicId) {
      this.setVideo(activeRoutePublicId);
    }

    let appliedSpeed = false;
    let seekedTo: number | null = null;
    let attemptedAutoplay = false;

    const prefs = this.loadPrefs();
    if (this.appliedSpeedForVideo !== video.publicId) {
      this.appliedSpeedForVideo = video.publicId;
      const rate = getPlaybackRateNumber(prefs);
      videoEl.defaultPlaybackRate = rate;
      videoEl.playbackRate = rate;
      appliedSpeed = true;
    }

    const resumeKey = `${video.publicId}|${requestedResumeSeconds ?? ""}`;
    if (this.appliedResumeForKey !== resumeKey) {
      this.appliedResumeForKey = resumeKey;
      const effectiveDuration =
        videoEl.readyState >= 1 && Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? videoEl.duration
          : video.durationSeconds;

      if (this.manualSeekForPublicId === video.publicId) {
        if (this.pendingPreMetadataSeekSeconds !== null && videoEl.readyState >= 1) {
          const maxSecs =
            Number.isFinite(effectiveDuration) && effectiveDuration > 0
              ? effectiveDuration
              : this.pendingPreMetadataSeekSeconds;
          const clampedManual = Math.max(0, Math.min(this.pendingPreMetadataSeekSeconds, maxSecs));
          this.pendingPreMetadataSeekSeconds = null;
          try {
            videoEl.currentTime = clampedManual;
            seekedTo = clampedManual;
          } catch {
            // Ignore seek errors before browser considers stream seekable
          }
        }
      } else {
        const safeResume = resolveSafeResumeTime(requestedResumeSeconds, effectiveDuration);
        const playbackIsAhead =
          this.hasPlaybackAdvanced && safeResume !== null && this.actualPlaybackSeconds >= safeResume;

        if (safeResume !== null && !playbackIsAhead) {
          try {
            videoEl.currentTime = safeResume;
            seekedTo = safeResume;
          } catch {
            // Ignore seek errors before browser considers stream seekable
          }
        }
      }
    }

    const autoplayKey = `${video.publicId}|${playlistPublicId}|${autoplayOnLoad ? "1" : "0"}`;
    if (autoplayOnLoad && this.appliedAutoplayForKey !== autoplayKey) {
      this.appliedAutoplayForKey = autoplayKey;
      attemptedAutoplay = true;
      void Promise.resolve(videoEl.play()).catch(() => {
        // Browser blocked unmuted autoplay; controls stay usable
      });
    }

    return { appliedSpeed, seekedTo, attemptedAutoplay };
  }

  /**
   * Coordinates initial history recording, cached-metadata player setup, and subsequent
   * same-video ?t= changes in one pass so cached metadata never creates duplicate initial writes.
   */
  syncLifecycle(params: {
    activeRoutePublicId: string;
    video: WatchVideoMetadata | null | undefined;
    videoEl: WatchVideoElementLike | null;
    isAuthenticated: boolean;
    requestedResumeSeconds: number | null;
    playlistPublicId: string;
    autoplayOnLoad: boolean;
  }): void {
    const {
      activeRoutePublicId,
      video,
      videoEl,
      isAuthenticated,
      requestedResumeSeconds,
      playlistPublicId,
      autoplayOnLoad,
    } = params;

    if (!video?.publicId || video.publicId !== activeRoutePublicId) return;
    if (this.currentPublicId !== activeRoutePublicId) {
      this.setVideo(activeRoutePublicId);
    }

    if (videoEl && videoEl.readyState >= 1) {
      this.applyPlayerSettingsFromMetadata({
        activeRoutePublicId,
        video,
        videoEl,
        requestedResumeSeconds,
        playlistPublicId,
        autoplayOnLoad,
      });
    }

    if (!isAuthenticated) return;

    const effectiveDuration =
      videoEl &&
      videoEl.readyState >= 1 &&
      Number.isFinite(videoEl.duration) &&
      videoEl.duration > 0
        ? videoEl.duration
        : video.durationSeconds;

    if (this.initializedHistoryForPublicId !== video.publicId) {
      this.initializedHistoryForPublicId = video.publicId;
      this.initialRequestedParamForPublicId = requestedResumeSeconds;
      const initialProgress = resolveInitialHistoryProgress(
        requestedResumeSeconds,
        effectiveDuration
      );
      const validatedInitialParam =
        effectiveDuration > 0
          ? resolveSafeResumeTime(requestedResumeSeconds, effectiveDuration)
          : null;
      this.historySync.recordInitialOpen(video.publicId, initialProgress, validatedInitialParam);
      return;
    }

    // Do not issue a redundant write if ?t= is still identical to the initial load
    // (for instance when metadata finishes loading for a durationSeconds===0 DB entry).
    if (requestedResumeSeconds === this.initialRequestedParamForPublicId) {
      return;
    }
    this.initialRequestedParamForPublicId = requestedResumeSeconds;

    const safeResume = resolveSafeResumeTime(requestedResumeSeconds, effectiveDuration);
    this.historySync.syncResumeParam(video.publicId, safeResume);
  }

  syncPlaybackProgress(params: {
    activeRoutePublicId: string;
    video: WatchVideoMetadata | null | undefined;
    videoEl: WatchVideoElementLike | null;
    isAuthenticated: boolean;
    force?: boolean;
  }): void {
    const { activeRoutePublicId, video, videoEl, isAuthenticated, force = false } = params;
    if (!activeRoutePublicId || !video) return;

    const rawProgress = videoEl && Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    const progress = Math.max(0, Math.floor(rawProgress));
    if (progress > 0) {
      this.hasPlaybackAdvanced = true;
      if (progress > this.actualPlaybackSeconds) {
        this.actualPlaybackSeconds = progress;
      }
    }

    if (!isAuthenticated) return;
    this.historySync.syncProgress(activeRoutePublicId, progress, { force });
  }

  /**
   * Resolves the next playlist watch href on video end only when playlist identity,
   * active video membership, next item, and autoplay preference are all valid.
   */
  resolveAutoplayNextHref(params: {
    videoPublicId: string | undefined;
    requestedPlaylistPublicId: string;
    playlistQueue: WatchPlaylistQueue | undefined | null;
  }): string | null {
    const { videoPublicId, requestedPlaylistPublicId, playlistQueue } = params;
    if (!videoPublicId || !requestedPlaylistPublicId || !playlistQueue) return null;
    if (playlistQueue.publicId !== requestedPlaylistPublicId) return null;

    const currentInQueue = playlistQueue.items.some(
      (item) => item.video.publicId === videoPublicId
    );
    if (!currentInQueue) return null;

    const prefs = this.loadPrefs();
    if (!prefs.autoplayNext) return null;

    const nextPublicId = findNextPlaylistItemPublicId(playlistQueue.items, videoPublicId);
    if (!nextPublicId) return null;

    const nextInQueue = playlistQueue.items.some((item) => item.video.publicId === nextPublicId);
    if (!nextInQueue) return null;

    return buildWatchHref(nextPublicId, {
      list: playlistQueue.publicId,
      autoplay: true,
    });
  }
}
