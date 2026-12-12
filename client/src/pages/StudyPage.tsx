import { Button } from "@/components/ui/button";
import { createLesson, loadPlaylists, savePlaylists, type FocusLesson, type FocusPlaylist } from "@/lib/playlist";
import { formatDuration, loadYouTubeIframeApi, parseYouTubePlaylistId, type YouTubePlayer } from "@/lib/youtube";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Clock3,
  Headphones,
  Library,
  ListVideo,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const formatClock = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  if (hours) return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
};

const playlistLabel = (playlistId: string) => `Playlist · ${playlistId.slice(-6)}`;

export default function StudyPage() {
  const [playlists, setPlaylists] = useState<FocusPlaylist[]>(() => loadPlaylists());
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [playlistUrl, setPlaylistUrl] = useState("");
  const [importError, setImportError] = useState("");
  const [playerError, setPlayerError] = useState("");
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ current: 0, total: 0 });
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(82);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [showImport, setShowImport] = useState(false);
  const [zenMode, setZenMode] = useState(false);

  const playerRef = useRef<YouTubePlayer | null>(null);
  const playerMountRef = useRef<HTMLDivElement | null>(null);
  const playlistsRef = useRef(playlists);
  const scanStoppedRef = useRef(false);
  const scanResolverRef = useRef<(() => void) | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const touchedByLearnerRef = useRef(false);
  const activeIdRef = useRef<string | null>(activePlaylistId);

  playlistsRef.current = playlists;
  activeIdRef.current = activePlaylistId;

  useEffect(() => {
    savePlaylists(playlists);
  }, [playlists]);

  const activePlaylist = useMemo(
    () => playlists.find((playlist) => playlist.playlistId === activePlaylistId) ?? null,
    [playlists, activePlaylistId]
  );

  const completedCount = activePlaylist?.videos.filter((video) => video.completed).length ?? 0;
  const completionPercent = activePlaylist?.videos.length
    ? Math.round((completedCount / activePlaylist.videos.length) * 100)
    : 0;

  const updatePlaylist = useCallback((playlistId: string, transform: (playlist: FocusPlaylist) => FocusPlaylist) => {
    setPlaylists((previous) =>
      previous.map((playlist) => (playlist.playlistId === playlistId ? transform(playlist) : playlist))
    );
  }, []);

  const setPlaylistVideos = useCallback(
    (playlistId: string, videoIds: string[]) => {
      updatePlaylist(playlistId, (playlist) => {
        const existing = new Map(playlist.videos.map((video) => [video.videoId, video]));
        const videos = videoIds.map((videoId, index) => existing.get(videoId) ?? createLesson(videoId, index));
        return { ...playlist, videos, updatedAt: Date.now() };
      });
    },
    [updatePlaylist]
  );

  const rememberCurrentVideo = useCallback(
    (player: YouTubePlayer) => {
      const playlistId = activeIdRef.current;
      if (!playlistId) return;
      const videoIds = player.getPlaylist();
      if (!videoIds.length) return;

      const data = player.getVideoData();
      const currentVideoId = data?.video_id || videoIds[Math.max(0, player.getPlaylistIndex())];
      const idIndex = currentVideoId ? videoIds.indexOf(currentVideoId) : -1;
      const nativeIndex = Math.max(0, Math.min(player.getPlaylistIndex(), videoIds.length - 1));
      const index = idIndex >= 0 ? idIndex : nativeIndex;
      const title = data?.title;
      const videoDuration = player.getDuration();
      const previous = playlistsRef.current.find((playlist) => playlist.playlistId === playlistId);
      const previousLesson = previous?.videos[index];
      const normalizedTitle = title?.trim();
      const queueMatches =
        previous?.videos.length === videoIds.length &&
        previous.videos.every((video, videoIndex) => video.videoId === videoIds[videoIndex]);
      const lessonChanged =
        !previousLesson ||
        previousLesson.videoId !== currentVideoId ||
        Boolean(normalizedTitle && previousLesson.title !== normalizedTitle) ||
        (videoDuration > 0 && previousLesson.duration !== videoDuration);
      if (
        previous &&
        previous.currentIndex === index &&
        previous.currentVideoId === currentVideoId &&
        queueMatches &&
        !lessonChanged
      ) {
        return;
      }

      updatePlaylist(playlistId, (playlist) => {
        const existing = new Map(playlist.videos.map((video) => [video.videoId, video]));
        const videos = videoIds.map((videoId, videoIndex) => existing.get(videoId) ?? createLesson(videoId, videoIndex));
        const current = videos[index];
        if (current && currentVideoId === current.videoId) {
          videos[index] = {
            ...current,
            title: title?.trim() || current.title,
            duration: videoDuration > 0 ? videoDuration : current.duration,
          };
        }
        return {
          ...playlist,
          videos,
          currentVideoId,
          currentIndex: index,
          updatedAt: Date.now(),
        };
      });
    },
    [updatePlaylist]
  );

  const markLessonComplete = useCallback(
    (videoId?: string) => {
      const playlistId = activeIdRef.current;
      if (!playlistId) return;
      const target = videoId ?? playerRef.current?.getVideoData()?.video_id;
      if (!target) return;
      updatePlaylist(playlistId, (playlist) => ({
        ...playlist,
        videos: playlist.videos.map((video) => (video.videoId === target ? { ...video, completed: true } : video)),
        updatedAt: Date.now(),
      }));
    },
    [updatePlaylist]
  );

  const finishScanWait = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    const resolve = scanResolverRef.current;
    scanResolverRef.current = null;
    resolve?.();
  }, []);

  useEffect(() => {
    if (!activePlaylistId || !playerMountRef.current) return;
    let disposed = false;
    let pollTimer: number | null = null;
    let player: YouTubePlayer | null = null;
    const playlistId = activePlaylistId;
    const saved = playlistsRef.current.find((item) => item.playlistId === playlistId);
    scanStoppedRef.current = false;
    touchedByLearnerRef.current = false;
    setPlayerError("");
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);

    const onReady = (readyPlayer: YouTubePlayer) => {
      if (disposed) return;
      player = readyPlayer;
      playerRef.current = readyPlayer;
      readyPlayer.setVolume(82);
      readyPlayer.cuePlaylist({
        listType: "playlist",
        list: playlistId,
        index: Math.max(0, saved?.currentIndex ?? 0),
      });

      const captureList = (attempt: number) => {
        if (disposed) return;
        const videoIds = readyPlayer.getPlaylist();
        if (videoIds.length) {
          setPlaylistVideos(playlistId, videoIds);
          const savedPlaylist = playlistsRef.current.find((item) => item.playlistId === playlistId);
          const hasUnresolved = videoIds.some((id) => {
            const stored = savedPlaylist?.videos.find((video) => video.videoId === id);
            return !stored || !stored.title || stored.title.startsWith("Lesson ") || !stored.duration;
          });
          if (!hasUnresolved) {
            setIsScanning(false);
            if (saved?.currentVideoId) {
              readyPlayer.cueVideoById({ videoId: saved.currentVideoId, suggestedQuality: "large" });
            }
            return;
          }
          setScanProgress({ current: 0, total: videoIds.length });
          setIsScanning(true);

          void (async () => {
            for (let index = 0; index < videoIds.length; index += 1) {
              if (scanStoppedRef.current || disposed) break;
              const videoId = videoIds[index];
              const stored = playlistsRef.current
                .find((item) => item.playlistId === playlistId)
                ?.videos.find((video) => video.videoId === videoId);
              setScanProgress({ current: index + 1, total: videoIds.length });
              if (stored?.title && !stored.title.startsWith("Lesson ") && stored.duration > 0) continue;

              await new Promise<void>((resolve) => {
                scanResolverRef.current = resolve;
                scanTimerRef.current = window.setTimeout(finishScanWait, 2200);
                readyPlayer.cueVideoById({ videoId, suggestedQuality: "small" });
                const startedAt = Date.now();
                const check = () => {
                  if (disposed || scanStoppedRef.current) {
                    finishScanWait();
                    return;
                  }
                  const data = readyPlayer.getVideoData();
                  if (data?.video_id === videoId && readyPlayer.getDuration() > 0) {
                    finishScanWait();
                    return;
                  }
                  if (Date.now() - startedAt < 1900) window.setTimeout(check, 100);
                };
                window.setTimeout(check, 120);
              });

              if (disposed) break;
              const data = readyPlayer.getVideoData();
              const videoDuration = readyPlayer.getDuration();
              if (data?.video_id === videoId) {
                updatePlaylist(playlistId, (current) => ({
                  ...current,
                  videos: current.videos.map((video) =>
                    video.videoId === videoId
                      ? { ...video, title: data.title?.trim() || video.title, duration: videoDuration || video.duration }
                      : video
                  ),
                  updatedAt: Date.now(),
                }));
              }
            }

            if (!disposed && !scanStoppedRef.current && !touchedByLearnerRef.current) {
              const restore = saved?.currentVideoId ?? videoIds[Math.max(0, saved?.currentIndex ?? 0)];
              if (restore) readyPlayer.cueVideoById({ videoId: restore, suggestedQuality: "large" });
            }
            if (!disposed) setIsScanning(false);
          })();
          return;
        }
        if (attempt < 35) pollTimer = window.setTimeout(() => captureList(attempt + 1), 250);
        else setPlayerError("This playlist could not be read. Check that it is public or unlisted, then try again.");
      };
      captureList(0);
    };

    const initialize = async () => {
      try {
        const YT = await loadYouTubeIframeApi();
        if (disposed || !playerMountRef.current) return;
        player = new YT.Player(playerMountRef.current, {
          width: "100%",
          height: "100%",
          host: "https://www.youtube-nocookie.com",
          playerVars: {
            autoplay: 0,
            controls: 0,
            disablekb: 1,
            enablejsapi: 1,
            fs: 0,
            iv_load_policy: 3,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => onReady(event.target),
            onStateChange: (event) => {
              const state = event.data;
              if (state === 1) {
                setIsPlaying(true);
                touchedByLearnerRef.current = true;
                if (scanResolverRef.current) finishScanWait();
              } else if (state === 2 || state === 0) {
                setIsPlaying(false);
              }
              if (state === 0) {
                rememberCurrentVideo(event.target);
                markLessonComplete(event.target.getVideoData()?.video_id);
              }
              if (state === 5 && scanResolverRef.current) finishScanWait();
              if (state === 1 || state === 2 || state === 3 || state === 5) rememberCurrentVideo(event.target);
            },
            onError: (event) => {
              const message =
                event.data === 101 || event.data === 150
                  ? "This video’s owner does not allow it to play in an embedded player."
                  : event.data === 2
                    ? "A video in this playlist has an invalid link."
                    : "This video could not be loaded from YouTube.";
              setPlayerError(message);
              setIsScanning(false);
            },
          },
        });
      } catch (error) {
        if (!disposed) setPlayerError(error instanceof Error ? error.message : "YouTube could not be reached.");
      }
    };

    void initialize();
    return () => {
      disposed = true;
      scanStoppedRef.current = true;
      finishScanWait();
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (playerRef.current === player) playerRef.current = null;
      player?.destroy();
    };
  }, [activePlaylistId, finishScanWait, markLessonComplete, rememberCurrentVideo, setPlaylistVideos, updatePlaylist]);

  useEffect(() => {
    if (!activePlaylistId) return;
    const timer = window.setInterval(() => {
      const player = playerRef.current;
      if (!player) return;
      const time = player.getCurrentTime();
      const total = player.getDuration();
      if (Number.isFinite(time)) setCurrentTime(time);
      if (Number.isFinite(total)) setDuration(total);
      if (player.getPlaylist().length) rememberCurrentVideo(player);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activePlaylistId, rememberCurrentVideo]);

  const importPlaylist = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedId = parseYouTubePlaylistId(playlistUrl);
    if (!parsedId) {
      setImportError("Paste a YouTube playlist link containing a playlist ID (list=…).");
      return;
    }
    setImportError("");
    setPlayerError("");
    setPlaylists((previous) => {
      if (previous.some((playlist) => playlist.playlistId === parsedId)) return previous;
      return [
        {
          playlistId: parsedId,
          title: playlistLabel(parsedId),
          videos: [],
          currentVideoId: null,
          currentIndex: 0,
          updatedAt: Date.now(),
        },
        ...previous,
      ];
    });
    setActivePlaylistId(parsedId);
    setShowImport(false);
    setPlaylistUrl("");
  };

  const startPlaylist = (playlistId: string) => {
    setPlayerError("");
    setActivePlaylistId(playlistId);
  };

  const leaveSession = () => {
    finishScanWait();
    scanStoppedRef.current = true;
    setIsScanning(false);
    setActivePlaylistId(null);
    setIsPlaying(false);
  };

  const takeControl = () => {
    touchedByLearnerRef.current = true;
    scanStoppedRef.current = true;
    finishScanWait();
    const playlist = activePlaylist;
    const player = playerRef.current;
    if (player && playlist?.currentVideoId) {
      player.cueVideoById({ videoId: playlist.currentVideoId, suggestedQuality: "large" });
    }
    setIsScanning(false);
  };

  const togglePlay = () => {
    const player = playerRef.current;
    if (!player) return;
    takeControl();
    if (isPlaying) player.pauseVideo();
    else player.playVideo();
  };

  const moveLesson = (direction: -1 | 1) => {
    const player = playerRef.current;
    if (!player || !activePlaylist) return;
    takeControl();
    const nextIndex = Math.max(0, Math.min(activePlaylist.videos.length - 1, player.getPlaylistIndex() + direction));
    player.playVideoAt(nextIndex);
  };

  const chooseLesson = (lesson: FocusLesson, index: number) => {
    const player = playerRef.current;
    if (!player) return;
    takeControl();
    player.playVideoAt(index);
    updatePlaylist(activePlaylistId!, (playlist) => ({
      ...playlist,
      currentVideoId: lesson.videoId,
      currentIndex: index,
      updatedAt: Date.now(),
    }));
  };

  const toggleCompletion = () => {
    if (!activePlaylist || !playerRef.current) return;
    takeControl();
    const currentId =
      playerRef.current.getVideoData()?.video_id ??
      activePlaylist.videos[playerRef.current.getPlaylistIndex()]?.videoId;
    if (!currentId) return;
    const isComplete = activePlaylist.videos.find((video) => video.videoId === currentId)?.completed ?? false;
    updatePlaylist(activePlaylist.playlistId, (playlist) => ({
      ...playlist,
      videos: playlist.videos.map((video) => (video.videoId === currentId ? { ...video, completed: !isComplete } : video)),
      updatedAt: Date.now(),
    }));
  };

  const currentIndex = activePlaylist
    ? Math.max(
        0,
        Math.min(activePlaylist.videos.length - 1, playerRef.current?.getPlaylistIndex() ?? activePlaylist.currentIndex)
      )
    : 0;
  const currentLesson = activePlaylist?.videos[currentIndex] ?? null;

  return (
    <div className={`study-shell ${zenMode ? "study-zen-fullscreen" : ""}`}>
      <div className="focus-app">
        <aside className="study-sidebar">
          <div className="sidebar-caption">STUDY SPACE</div>
          <button
            className={`study-nav-item ${!activePlaylist ? "study-nav-item-active" : ""}`}
            onClick={leaveSession}
          >
            <Library size={17} strokeWidth={1.8} />
            <span>Study Library</span>
            <span className="nav-count">{playlists.length || "—"}</span>
          </button>
          <button
            className={`study-nav-item ${activePlaylist ? "study-nav-item-active" : ""}`}
            onClick={() => activePlaylist && setActivePlaylistId(activePlaylist.playlistId)}
            disabled={!activePlaylist}
          >
            <Headphones size={17} strokeWidth={1.8} />
            <span>Focus Session</span>
            {activePlaylist && <span className="live-dot" aria-label="Session active" />}
          </button>

          <div className="sidebar-section-head">
            <div className="sidebar-caption">YOUR PLAYLISTS</div>
            <button
              className="icon-button sidebar-add"
              onClick={() => {
                leaveSession();
                setShowImport(true);
                window.setTimeout(() => document.getElementById("playlist-url")?.focus(), 60);
              }}
              aria-label="Add playlist"
            >
              <Plus size={16} />
            </button>
          </div>
          <div className="sidebar-playlists">
            {playlists.length === 0 ? (
              <div className="sidebar-empty">Your learning path starts with one playlist.</div>
            ) : (
              playlists.map((playlist) => (
                <button
                  key={playlist.playlistId}
                  className={`sidebar-playlist ${activePlaylistId === playlist.playlistId ? "sidebar-playlist-active" : ""}`}
                  onClick={() => startPlaylist(playlist.playlistId)}
                >
                  <span className="playlist-mini-icon">
                    <ListVideo size={16} />
                  </span>
                  <span className="sidebar-playlist-copy">
                    <span>{playlist.title}</span>
                    <small>
                      {playlist.videos.length
                        ? `${playlist.videos.filter((item) => item.completed).length}/${playlist.videos.length} lessons`
                        : "Loading lessons"}
                    </small>
                  </span>
                </button>
              ))
            )}
          </div>

          <div className="sidebar-bottom">
            <div className="sidebar-rule" />
            <div className="privacy-card">
              <div className="privacy-icon">
                <LockKeyhole size={15} />
              </div>
              <div>
                <strong>Your space stays yours</strong>
                <span>Progress is saved on this device.</span>
              </div>
            </div>
          </div>
        </aside>

        <div className="study-main-area">
          <div className="study-topbar">
            <div className="topbar-context">
              <span className="status-spark">
                <Sparkles size={13} />
              </span>
              <span>STUDY MODE</span>
              <span className="topbar-divider">/</span>
              <span className="topbar-subtitle">Distraction-free playlist learning</span>
            </div>
            <div className="topbar-actions">
              <div className="quiet-status">
                <span className="quiet-status-dot" /> Distractions off
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setZenMode((prev) => !prev)}
                className="h-8 gap-1.5 text-xs"
              >
                {zenMode ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                <span>{zenMode ? "Exit Zen Focus" : "Zen Focus"}</span>
              </Button>
            </div>
          </div>

          {activePlaylist ? (
            <section className="workspace">
              <div className="workspace-heading">
                <button className="back-link" onClick={leaveSession}>
                  <ArrowLeft size={16} /> Study Library
                </button>
                <div className="workspace-title-row">
                  <div>
                    <p className="eyebrow">
                      FOCUS SESSION <span className="eyebrow-line" />
                    </p>
                    <h1>{activePlaylist.title}</h1>
                  </div>
                  <div className="progress-summary">
                    <div className="progress-copy">
                      <span>
                        {completedCount} of {activePlaylist.videos.length} lessons complete
                      </span>
                      <strong>{completionPercent}%</strong>
                    </div>
                    <div className="progress-track">
                      <span style={{ width: `${completionPercent}%` }} />
                    </div>
                  </div>
                </div>
              </div>

              <div className="workspace-grid">
                <section className="lesson-column" aria-label="Current lesson">
                  <div className="lesson-kicker">
                    <span>NOW LEARNING</span>
                    <span className="lesson-order">
                      LESSON {activePlaylist.videos.length ? currentIndex + 1 : 0} <span>/</span>{" "}
                      {activePlaylist.videos.length}
                    </span>
                  </div>
                  <div className="video-frame" ref={playerMountRef}>
                    {isScanning && (
                      <div className="indexing-cover">
                        <div className="indexing-mark">
                          <span />
                          <span />
                          <span />
                        </div>
                        <div className="indexing-label">
                          <LoaderCircle size={15} className="spin" /> Preparing your lesson list
                        </div>
                        <div className="indexing-detail">
                          Reading titles and durations · {scanProgress.current} of {scanProgress.total}
                        </div>
                        <button className="indexing-continue" onClick={takeControl}>
                          Start now <ArrowRight size={14} />
                        </button>
                      </div>
                    )}
                    {playerError && (
                      <div className="player-error">
                        <strong>Can’t play this playlist here</strong>
                        <span>{playerError}</span>
                        {currentLesson && (
                          <a
                            href={`https://www.youtube.com/watch?v=${currentLesson.videoId}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open this lesson on YouTube <ArrowRight size={14} />
                          </a>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="player-controls">
                    <div className="transport-controls">
                      <button
                        className="transport-skip"
                        onClick={() => moveLesson(-1)}
                        disabled={!activePlaylist.videos.length}
                        aria-label="Previous lesson"
                      >
                        <SkipBack size={18} />
                      </button>
                      <button
                        className="transport-play"
                        onClick={togglePlay}
                        disabled={!activePlaylist.videos.length || isScanning}
                        aria-label={isPlaying ? "Pause" : "Play"}
                      >
                        {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
                      </button>
                      <button
                        className="transport-skip"
                        onClick={() => moveLesson(1)}
                        disabled={!activePlaylist.videos.length}
                        aria-label="Next lesson"
                      >
                        <SkipForward size={18} />
                      </button>
                    </div>
                    <div className="timeline-block">
                      <div className="timeline-times">
                        <span>{formatClock(currentTime)}</span>
                        <span>{formatClock(duration || currentLesson?.duration || 0)}</span>
                      </div>
                      <input
                        aria-label="Seek through lesson"
                        className="timeline-slider"
                        type="range"
                        min="0"
                        max={Math.max(duration, 1)}
                        value={Math.min(currentTime, duration || 1)}
                        onChange={(event) => {
                          takeControl();
                          playerRef.current?.seekTo(Number(event.target.value), true);
                          setCurrentTime(Number(event.target.value));
                        }}
                        style={
                          {
                            "--range-progress": `${duration ? (currentTime / duration) * 100 : 0}%`,
                          } as React.CSSProperties
                        }
                      />
                    </div>
                    <div className="control-end">
                      <button
                        className="control-text-button"
                        onClick={() => {
                          takeControl();
                          const next = playbackRate >= 2 ? 1 : playbackRate + 0.25;
                          playerRef.current?.setPlaybackRate(next);
                          setPlaybackRate(next);
                        }}
                        title="Change playback speed"
                      >
                        {playbackRate}×
                      </button>
                      <button
                        className="control-icon"
                        onClick={() => {
                          takeControl();
                          if (isMuted) playerRef.current?.unMute();
                          else playerRef.current?.mute();
                          setIsMuted(!isMuted);
                        }}
                        aria-label={isMuted ? "Unmute" : "Mute"}
                      >
                        {isMuted ? <VolumeX size={17} /> : <Volume2 size={17} />}
                      </button>
                      <input
                        className="volume-slider"
                        aria-label="Volume"
                        type="range"
                        min="0"
                        max="100"
                        value={volume}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          setVolume(next);
                          playerRef.current?.setVolume(next);
                          if (next > 0 && isMuted) {
                            playerRef.current?.unMute();
                            setIsMuted(false);
                          }
                        }}
                      />
                      <button
                        className="control-icon fullscreen-control"
                        onClick={() => playerMountRef.current?.requestFullscreen?.()}
                        aria-label="Enter fullscreen"
                      >
                        <Maximize2 size={17} />
                      </button>
                    </div>
                  </div>

                  <div className="lesson-details">
                    <div className="lesson-info">
                      <div className="lesson-title-line">
                        <h2>{currentLesson?.title ?? "Your first lesson is getting ready"}</h2>
                        <span className="duration-pill">
                          <Clock3 size={14} /> {formatDuration(duration || currentLesson?.duration || 0)}
                        </span>
                      </div>
                      <p>
                        {currentLesson
                          ? `Lesson ${currentIndex + 1} in your playlist`
                          : "Paste a playlist link to bring your lessons into MyTube."}
                      </p>
                    </div>
                    <button
                      className={`complete-button ${currentLesson?.completed ? "complete-button-done" : ""}`}
                      onClick={toggleCompletion}
                      disabled={!currentLesson}
                    >
                      {currentLesson?.completed ? <CheckCircle2 size={17} /> : <Check size={17} />}
                      {currentLesson?.completed ? "Completed" : "Mark complete"}
                    </button>
                  </div>
                  <div className="privacy-strip">
                    <ShieldCheck size={16} />
                    <span>One playlist, one player. No comments or recommendation feed around your lesson.</span>
                    <span className="privacy-strip-end">FOCUS MODE</span>
                  </div>
                </section>

                <aside className="lesson-queue" aria-label="Playlist lessons">
                  <div className="queue-header">
                    <div>
                      <div className="queue-label">YOUR LEARNING PATH</div>
                      <h2>
                        Lessons <span>{activePlaylist.videos.length}</span>
                      </h2>
                    </div>
                    <button
                      className="queue-menu"
                      onClick={() => {
                        leaveSession();
                        setShowImport(true);
                      }}
                      aria-label="Add another playlist"
                    >
                      <Plus size={17} />
                    </button>
                  </div>
                  <div className="queue-progress">
                    <div className="queue-progress-line">
                      <span style={{ width: `${completionPercent}%` }} />
                    </div>
                    <span>
                      {completedCount} done · {Math.max(0, activePlaylist.videos.length - completedCount)} to go
                    </span>
                  </div>
                  <div className="lesson-list">
                    {activePlaylist.videos.length === 0 ? (
                      <div className="queue-loading">
                        <LoaderCircle className="spin" size={20} />
                        <strong>Finding your lessons</strong>
                        <span>Titles and durations will appear here as the playlist loads.</span>
                      </div>
                    ) : (
                      activePlaylist.videos.map((lesson, index) => {
                        const isCurrent = currentIndex === index;
                        return (
                          <button
                            key={lesson.videoId}
                            className={`lesson-row ${isCurrent ? "lesson-row-current" : ""} ${
                              lesson.completed ? "lesson-row-complete" : ""
                            }`}
                            onClick={() => chooseLesson(lesson, index)}
                          >
                            <span className={`lesson-number ${lesson.completed ? "lesson-number-done" : ""}`}>
                              {lesson.completed ? (
                                <Check size={13} />
                              ) : isCurrent ? (
                                <Play size={12} fill="currentColor" />
                              ) : (
                                String(index + 1).padStart(2, "0")
                              )}
                            </span>
                            <span className="lesson-row-copy">
                              <span className="lesson-row-title">{lesson.title}</span>
                              <span className="lesson-row-meta">
                                {lesson.completed ? "Completed" : isCurrent ? "In progress" : "Lesson"}
                                <i />
                                {formatDuration(lesson.duration)}
                              </span>
                            </span>
                            <span className="lesson-row-end">
                              {isCurrent ? (
                                <span className="equalizer">
                                  <i />
                                  <i />
                                  <i />
                                </span>
                              ) : lesson.completed ? (
                                <CheckCircle2 size={15} />
                              ) : (
                                <span>›</span>
                              )}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                  <div className="queue-footer">
                    <div className="queue-footer-icon">
                      <BookOpen size={16} />
                    </div>
                    <div>
                      <strong>Keep your place</strong>
                      <span>Come back anytime. Your progress stays here.</span>
                    </div>
                  </div>
                </aside>
              </div>
            </section>
          ) : (
            <section className="library-page">
              <div className="welcome-row">
                <div>
                  <p className="eyebrow">
                    YOUR STUDY SPACE <span className="eyebrow-line" />
                  </p>
                  <h1>
                    Make space <span>to focus.</span>
                  </h1>
                  <p className="welcome-subtitle">Your playlist, your pace. Nothing else in the way.</p>
                </div>
                <div className="welcome-note">
                  <span className="note-mark">“</span>
                  <div>
                    <strong>Small steps add up.</strong>
                    <span>Pick one lesson and begin.</span>
                  </div>
                </div>
              </div>

              <div className="library-grid">
                <div className="library-main-column">
                  <div className={`import-card ${showImport ? "import-card-open" : ""}`}>
                    <div className="import-card-head">
                      <div className="import-icon">
                        <ListVideo size={19} />
                      </div>
                      <div>
                        <span className="card-overline">A CLEAR PATH, STARTING HERE</span>
                        <h2>Bring in a playlist</h2>
                        <p>Paste a YouTube playlist link. We’ll keep the lesson and leave the noise.</p>
                      </div>
                      <div className="import-step">01 / 01</div>
                    </div>
                    <form className="import-form" onSubmit={importPlaylist}>
                      <div className="url-field-wrap">
                        <span className="url-field-icon">
                          <Plus size={17} />
                        </span>
                        <input
                          id="playlist-url"
                          type="url"
                          autoComplete="url"
                          placeholder="Paste a YouTube playlist URL"
                          value={playlistUrl}
                          onChange={(event) => {
                            setPlaylistUrl(event.target.value);
                            setImportError("");
                          }}
                          aria-label="YouTube playlist URL"
                        />
                        <span className="url-format">youtube.com</span>
                      </div>
                      <button type="submit" className="import-submit" disabled={!playlistUrl.trim()}>
                        Load playlist <ArrowRight size={16} />
                      </button>
                    </form>
                    {importError && <p className="form-error">{importError}</p>}
                    <div className="import-footnote">
                      <LockKeyhole size={14} />
                      <span>Your playlist library and progress are saved locally on this device.</span>
                    </div>
                  </div>

                  <div className="library-section-heading">
                    <div>
                      <p className="eyebrow">
                        YOUR COLLECTION <span className="eyebrow-line" />
                      </p>
                      <h2>
                        Your playlists{" "}
                        <span className="playlist-total">{playlists.length.toString().padStart(2, "0")}</span>
                      </h2>
                    </div>
                    <button
                      className="text-action"
                      onClick={() => {
                        setShowImport(true);
                        document.getElementById("playlist-url")?.focus();
                      }}
                    >
                      Add a playlist <Plus size={15} />
                    </button>
                  </div>
                  {playlists.length ? (
                    <div className="library-list">
                      {playlists.map((playlist, index) => {
                        const done = playlist.videos.filter((video) => video.completed).length;
                        const percent = playlist.videos.length ? Math.round((done / playlist.videos.length) * 100) : 0;
                        const thumbnailId = playlist.videos[0]?.videoId;
                        return (
                          <button
                            key={playlist.playlistId}
                            className="library-row"
                            onClick={() => startPlaylist(playlist.playlistId)}
                          >
                            <div className="library-thumbnail">
                              {thumbnailId ? (
                                <img src={`https://i.ytimg.com/vi/${thumbnailId}/mqdefault.jpg`} alt="" />
                              ) : (
                                <span className="thumbnail-placeholder">
                                  <ListVideo size={20} />
                                </span>
                              )}
                              <span className="thumbnail-play">
                                <Play size={14} fill="currentColor" />
                              </span>
                            </div>
                            <div className="library-row-main">
                              <span className="library-row-index">PATH {String(index + 1).padStart(2, "0")}</span>
                              <strong>{playlist.title}</strong>
                              <span>
                                {playlist.videos.length} lessons <i /> {done} complete
                              </span>
                            </div>
                            <div className="library-row-progress">
                              <span>{percent}%</span>
                              <div>
                                <span style={{ width: `${percent}%` }} />
                              </div>
                            </div>
                            <span className="library-row-arrow">
                              <ArrowRight size={17} />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="empty-library">
                      <div className="empty-copy">
                        <strong>Your next lesson starts with one link.</strong>
                        <span>When you add a playlist, it’ll be waiting here—ready when you are.</span>
                      </div>
                      <button
                        className="empty-cta"
                        onClick={() => {
                          setShowImport(true);
                          document.getElementById("playlist-url")?.focus();
                        }}
                      >
                        Add your first playlist <ArrowRight size={15} />
                      </button>
                    </div>
                  )}
                </div>

                <aside className="library-aside">
                  <div className="focus-card">
                    <div className="focus-card-top">
                      <div className="focus-orbit">
                        <span className="orbit-ring orbit-ring-one" />
                        <span className="orbit-ring orbit-ring-two" />
                        <span className="orbit-core">
                          <Headphones size={18} />
                        </span>
                      </div>
                      <span className="focus-card-chip">
                        <span /> READY
                      </span>
                    </div>
                    <div className="focus-card-title">
                      <span>THE FOCUS PROMISE</span>
                      <h2>
                        No rabbit
                        <br />
                        holes.
                      </h2>
                    </div>
                    <p>A calmer place to learn, built around the playlists you already trust.</p>
                    <div className="focus-benefits">
                      <div>
                        <span>
                          <Check size={13} />
                        </span>
                        <strong>One lesson at a time</strong>
                      </div>
                      <div>
                        <span>
                          <Check size={13} />
                        </span>
                        <strong>No recommendation feed</strong>
                      </div>
                      <div>
                        <span>
                          <Check size={13} />
                        </span>
                        <strong>Your progress, remembered</strong>
                      </div>
                    </div>
                  </div>
                  <div className="aside-note">
                    <div className="aside-note-icon">
                      <Clock3 size={16} />
                    </div>
                    <div>
                      <strong>Start where you left off.</strong>
                      <span>MyTube remembers the last lesson you opened for each playlist.</span>
                    </div>
                  </div>
                </aside>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
