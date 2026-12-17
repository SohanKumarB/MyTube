import { useAuth } from "@/_core/hooks/useAuth";
import { VideoIntelligencePanel } from "@/components/ai/VideoIntelligencePanel";
import { EmptyState } from "@/components/common/EmptyState";
import { SaveToPlaylistDialog } from "@/components/video/SaveToPlaylistDialog";
import { ReportVideoDialog } from "@/components/video/ReportVideoDialog";
import { SubscribeButton } from "@/components/video/SubscribeButton";
import { VideoComments } from "@/components/video/VideoComments";
import { VideoTranscriptPanel } from "@/components/video/VideoTranscriptPanel";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeDate } from "@/lib/format";
import { submitSafely } from "@/lib/pagination";
import { PlaybackTelemetryController } from "@/lib/playbackHeartbeat";
import { parseResumeParam } from "@/lib/playbackPrefs";
import { trpc } from "@/lib/trpc";
import { WatchHistorySyncController } from "@/lib/watchHistorySync";
import { seekWatchVideoElement } from "@/lib/watchIntelligence";
import { WatchPlayerController } from "@/lib/watchPlayerController";
import { formatDuration } from "@/lib/youtube";
import {
  ArrowLeft,
  Check,
  Clock,
  Eye,
  EyeOff,
  Flag,
  Globe,
  LayoutDashboard,
  ListPlus,
  ListVideo,
  Lock,
  Play,
  Share2,
  Subtitles,
  ThumbsUp,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { toast } from "sonner";

export default function WatchPage() {
  const params = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const search = useSearch();
  const searchParams = new URLSearchParams(search);
  const playlistPublicId = searchParams.get("list") ?? "";
  const requestedResumeSeconds = parseResumeParam(search);
  const shouldAutoplayOnLoad = searchParams.get("autoplay") === "1";
  const { isAuthenticated } = useAuth();
  const utils = trpc.useUtils();
  const publicId = params.id ?? "";
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [liveViews, setLiveViews] = useState<number | null>(null);
  const [currentPlaybackSeconds, setCurrentPlaybackSeconds] = useState(0);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [reportDialogOpen, setReportDialogOpen] = useState(false);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);

  const videoQuery = trpc.video.getById.useQuery(
    { publicId },
    { enabled: Boolean(publicId), retry: false }
  );
  const transcriptQuery = trpc.transcript.get.useQuery(
    { publicId },
    { enabled: Boolean(publicId) && Boolean(videoQuery.data), retry: false }
  );
  const likeStateQuery = trpc.engagement.getLikeState.useQuery(
    { publicId },
    { enabled: Boolean(publicId) && Boolean(videoQuery.data), retry: false }
  );
  const watchLaterIdsQuery = trpc.watchLater.listVideoIds.useQuery(undefined, {
    enabled: isAuthenticated,
    staleTime: 30_000,
  });
  const playlistQueueQuery = trpc.playlist.getById.useQuery(
    { playlistPublicId },
    { enabled: Boolean(playlistPublicId), retry: false }
  );
  const upNextQuery = trpc.video.listFeed.useQuery(
    { excludePublicId: publicId, sort: "recent", limit: 8 },
    { enabled: Boolean(publicId) }
  );

  const incrementViewMutation = trpc.video.incrementView.useMutation({
    onSuccess: (data) => setLiveViews(data.viewsCount),
  });
  const recordHistoryMutation = trpc.history.recordView.useMutation();
  const recordHistoryMutateRef = useRef(recordHistoryMutation.mutateAsync);
  recordHistoryMutateRef.current = recordHistoryMutation.mutateAsync;

  const startTelemetryMutation = trpc.analytics.startPlaybackSession.useMutation();
  const startTelemetryMutateRef = useRef(startTelemetryMutation.mutateAsync);
  startTelemetryMutateRef.current = startTelemetryMutation.mutateAsync;

  const sendTelemetryHeartbeatMutation = trpc.analytics.recordPlaybackHeartbeat.useMutation();
  const sendTelemetryHeartbeatMutateRef = useRef(sendTelemetryHeartbeatMutation.mutateAsync);
  sendTelemetryHeartbeatMutateRef.current = sendTelemetryHeartbeatMutation.mutateAsync;

  const telemetryRef = useRef<PlaybackTelemetryController | null>(null);
  if (telemetryRef.current === null) {
    telemetryRef.current = new PlaybackTelemetryController({
      intervalMs: 15_000,
      getPositionSeconds: () => videoRef.current?.currentTime ?? 0,
      startSession: (targetPublicId) =>
        startTelemetryMutateRef.current({ publicId: targetPublicId }),
      sendHeartbeat: (payload) => sendTelemetryHeartbeatMutateRef.current(payload),
    });
  }

  const historySyncRef = useRef<WatchHistorySyncController | null>(null);
  if (historySyncRef.current === null) {
    historySyncRef.current = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: (targetPublicId, progressSeconds, meta) =>
        submitSafely(async () => {
          await recordHistoryMutateRef.current({
            videoPublicId: targetPublicId,
            progressSeconds,
          });
          if (meta.isInitial || meta.isFinal) {
            await utils.history.list.invalidate();
          }
        }),
    });
  }

  const playerControllerRef = useRef<WatchPlayerController | null>(null);
  if (playerControllerRef.current === null) {
    playerControllerRef.current = new WatchPlayerController({
      historySync: historySyncRef.current,
    });
  }

  useEffect(() => {
    const onVisibilityChange = () => {
      if (typeof document === "undefined") return;
      telemetryRef.current?.setPageVisible(document.visibilityState === "visible");
    };
    if (typeof document !== "undefined") {
      telemetryRef.current?.setPageVisible(document.visibilityState === "visible");
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      historySyncRef.current?.dispose();
      telemetryRef.current?.dispose();
    };
  }, []);
  const saveWatchLaterMutation = trpc.watchLater.save.useMutation({
    onSuccess: async (res) => {
      await Promise.all([
        utils.watchLater.listVideoIds.invalidate(),
        utils.watchLater.list.invalidate(),
        utils.playlist.saveStateForVideo.invalidate({ videoPublicId: publicId }),
      ]);
      toast.success(res.alreadyPresent ? "Already in Watch Later" : "Saved to Watch Later");
    },
    onError: (err) => toast.error(err.message || "Could not save to Watch Later."),
  });
  const removeWatchLaterMutation = trpc.watchLater.remove.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.watchLater.listVideoIds.invalidate(),
        utils.watchLater.list.invalidate(),
        utils.playlist.saveStateForVideo.invalidate({ videoPublicId: publicId }),
      ]);
      toast.success("Removed from Watch Later");
    },
    onError: (err) => toast.error(err.message || "Could not remove from Watch Later."),
  });

  const likeMutation = trpc.engagement.likeVideo.useMutation({
    onSuccess: async (next) => {
      utils.engagement.getLikeState.setData({ publicId }, next);
      await utils.video.listFeed.invalidate();
    },
    onError: (err) => toast.error(err.message || "Could not like video."),
  });

  const unlikeMutation = trpc.engagement.unlikeVideo.useMutation({
    onSuccess: async (next) => {
      utils.engagement.getLikeState.setData({ publicId }, next);
      await utils.video.listFeed.invalidate();
    },
    onError: (err) => toast.error(err.message || "Could not remove like."),
  });

  useEffect(() => {
    playerControllerRef.current?.setVideo(publicId || null);
    telemetryRef.current?.setVideo(publicId || null);
    setLiveViews(null);
    setCurrentPlaybackSeconds(0);
  }, [publicId]);

  useEffect(() => {
    const tracks = videoRef.current?.textTracks;
    if (!tracks || tracks.length === 0) return;
    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      if (track) {
        track.mode = captionsEnabled ? "showing" : "hidden";
      }
    }
  }, [captionsEnabled, transcriptQuery.data?.transcript?.captionsUrl, videoQuery.data?.publicId]);

  useEffect(() => {
    playerControllerRef.current?.syncLifecycle({
      activeRoutePublicId: publicId,
      video: videoQuery.data,
      videoEl: videoRef.current,
      isAuthenticated,
      requestedResumeSeconds,
      playlistPublicId,
      autoplayOnLoad: shouldAutoplayOnLoad,
    });
  }, [
    isAuthenticated,
    publicId,
    videoQuery.data?.publicId,
    videoQuery.data?.durationSeconds,
    requestedResumeSeconds,
    playlistPublicId,
    shouldAutoplayOnLoad,
  ]);

  const handleLoadedMetadata = () => {
    playerControllerRef.current?.applyPlayerSettingsFromMetadata({
      activeRoutePublicId: publicId,
      video: videoQuery.data,
      videoEl: videoRef.current,
      requestedResumeSeconds,
      playlistPublicId,
      autoplayOnLoad: shouldAutoplayOnLoad,
    });
  };

  const syncHistoryProgress = (force = false) => {
    playerControllerRef.current?.syncPlaybackProgress({
      activeRoutePublicId: publicId,
      video: videoQuery.data,
      videoEl: videoRef.current,
      isAuthenticated,
      force,
    });
  };

  const handleSeekSeconds = (secs: number) => {
    const el = videoRef.current;
    const readyState = el ? el.readyState : 0;
    const res = seekWatchVideoElement(el, secs, (clampedSeconds) => {
      if (publicId) {
        playerControllerRef.current?.recordManualSeek(publicId, clampedSeconds, readyState);
      }
      syncHistoryProgress(false);
    });
    if (res.sought && res.clampedSeconds !== null) {
      setCurrentPlaybackSeconds(Math.floor(res.clampedSeconds));
    }
  };

  const handleFirstPlay = () => {
    if (!publicId) return;
    if (playerControllerRef.current?.markViewCountedIfNeeded(publicId)) {
      incrementViewMutation.mutate({ publicId });
    }
    syncHistoryProgress(false);
  };

  const handleVideoEnded = () => {
    telemetryRef.current?.handleEnded();
    syncHistoryProgress(true);

    const nextHref = playerControllerRef.current?.resolveAutoplayNextHref({
      videoPublicId: videoQuery.data?.publicId,
      requestedPlaylistPublicId: playlistPublicId,
      playlistQueue: playlistQueueQuery.data,
    });
    if (nextHref) {
      setLocation(nextHref);
    }
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success("Video link copied");
    } catch {
      toast.info(window.location.href);
    }
  };

  const handleToggleLike = () => {
    if (!isAuthenticated) {
      toast.info("Sign in to like videos.");
      setLocation("/auth");
      return;
    }
    if (likeStateQuery.data?.isLiked) {
      unlikeMutation.mutate({ publicId });
    } else {
      likeMutation.mutate({ publicId });
    }
  };

  const inWatchLater = Boolean(watchLaterIdsQuery.data?.includes(publicId));
  const isWatchLaterPending = saveWatchLaterMutation.isPending || removeWatchLaterMutation.isPending;

  const handleToggleWatchLater = () => {
    if (!isAuthenticated) {
      toast.info("Sign in to save videos to Watch Later.");
      setLocation("/auth");
      return;
    }
    if (inWatchLater) {
      void submitSafely(() => removeWatchLaterMutation.mutateAsync({ videoPublicId: publicId }));
    } else {
      void submitSafely(() => saveWatchLaterMutation.mutateAsync({ videoPublicId: publicId }));
    }
  };

  const handleOpenSaveDialog = () => {
    if (!isAuthenticated) {
      toast.info("Sign in to save videos to playlists.");
      setLocation("/auth");
      return;
    }
    setSaveDialogOpen(true);
  };

  const handleOpenReportDialog = () => {
    if (!isAuthenticated) {
      toast.info("Sign in to report videos.");
      setLocation("/auth");
      return;
    }
    setReportDialogOpen(true);
  };

  if (videoQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-32" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <Skeleton className="aspect-video w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
          <div className="space-y-3 lg:col-span-4">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (videoQuery.isError || !videoQuery.data) {
    const isForbidden = videoQuery.error?.data?.code === "FORBIDDEN";
    const errMsg = videoQuery.error?.message ?? "";
    const isUnavailable =
      isForbidden &&
      (errMsg.toLowerCase().includes("unavailable") ||
        errMsg.toLowerCase().includes("moderation"));
    return (
      <div className="mx-auto max-w-xl py-8 space-y-4">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href="/">
            <ArrowLeft className="h-4 w-4" />
            Back to Home
          </Link>
        </Button>
        <EmptyState
          icon={isUnavailable ? EyeOff : isForbidden ? Lock : EyeOff}
          title={
            isUnavailable
              ? "This video is unavailable"
              : isForbidden
                ? "This video is private"
                : "Video not found"
          }
          description={
            isUnavailable
              ? errMsg || "This video is currently unavailable due to moderation."
              : isForbidden
                ? "Only the video owner can watch this private video."
                : "This video may have been deleted or the link is incorrect."
          }
          primaryAction={{ label: "Browse Home Feed", href: "/" }}
          secondaryAction={isForbidden && !isUnavailable ? { label: "Sign In", href: "/auth" } : undefined}
        />
      </div>
    );
  }

  const video = videoQuery.data;
  const displayViews = liveViews ?? video.viewsCount;
  const likesCount = likeStateQuery.data?.likesCount ?? video.likesCount;
  const isLiked = likeStateQuery.data?.isLiked ?? false;
  const isLikePending = likeMutation.isPending || unlikeMutation.isPending;

  const channelInitials = video.channelName
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href="/">
            <ArrowLeft className="h-4 w-4" />
            Back to Home
          </Link>
        </Button>
        <div className="flex items-center gap-2">
          {video.categoryName && <Badge variant="secondary">{video.categoryName}</Badge>}
          {video.visibility !== "public" && (
            <Badge variant="outline" className="gap-1 capitalize">
              {video.visibility === "private" ? <Lock className="h-3 w-3" /> : <Globe className="h-3 w-3" />}
              {video.visibility}
            </Badge>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Player, Engagement & Comments */}
        <div className="space-y-4 lg:col-span-8">
          <div className="overflow-hidden rounded-xl border border-border bg-black shadow-sm">
            <video
              ref={videoRef}
              key={video.publicId}
              src={video.videoUrl}
              poster={video.thumbnailUrl ?? undefined}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={() => {
                const activeId = videoQuery.data?.publicId;
                const el = videoRef.current;
                if (!activeId) return;
                playerControllerRef.current?.observeTimeUpdate(activeId, el);
                if (el && Number.isFinite(el.currentTime) && el.currentTime >= 0) {
                  const nextSec = Math.floor(el.currentTime);
                  setCurrentPlaybackSeconds((prev) => (prev === nextSec ? prev : nextSec));
                }
              }}
              onPlay={handleFirstPlay}
              onPlaying={() => {
                telemetryRef.current?.setBuffering(false);
                telemetryRef.current?.setPlaying(true);
              }}
              onWaiting={() => telemetryRef.current?.setBuffering(true)}
              onPause={() => {
                telemetryRef.current?.setPlaying(false);
                syncHistoryProgress(false);
              }}
              onEnded={handleVideoEnded}
              onError={() => {
                telemetryRef.current?.handleError();
              }}
              className="aspect-video w-full bg-black"
            >
              {transcriptQuery.data?.transcript?.captionsUrl && (
                <track
                  key={transcriptQuery.data.transcript.captionsUrl}
                  kind="subtitles"
                  src={transcriptQuery.data.transcript.captionsUrl}
                  srcLang={transcriptQuery.data.transcript.language}
                  label={transcriptQuery.data.transcript.language.toUpperCase()}
                  default={captionsEnabled}
                />
              )}
            </video>
          </div>

          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    {video.title}
                  </h1>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <Eye className="h-3.5 w-3.5" />
                      {displayViews.toLocaleString()} view{displayViews === 1 ? "" : "s"}
                    </span>
                    <span>•</span>
                    <span>Uploaded {formatRelativeDate(video.createdAt)}</span>
                    {video.durationSeconds > 0 && (
                      <>
                        <span>•</span>
                        <span>{formatDuration(video.durationSeconds)}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant={isLiked ? "default" : "outline"}
                    size="sm"
                    disabled={isLikePending}
                    onClick={handleToggleLike}
                    className="gap-1.5 rounded-full"
                    aria-pressed={isLiked}
                  >
                    <ThumbsUp className="h-4 w-4" />
                    <span>{likesCount.toLocaleString()}</span>
                  </Button>
                  <Button
                    type="button"
                    variant={inWatchLater ? "default" : "outline"}
                    size="sm"
                    disabled={isWatchLaterPending}
                    onClick={handleToggleWatchLater}
                    className="gap-1.5 rounded-full"
                    aria-pressed={inWatchLater}
                  >
                    {inWatchLater ? <Check className="h-4 w-4" /> : <Clock className="h-4 w-4" />}
                    <span>Watch Later</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleOpenSaveDialog}
                    className="gap-1.5 rounded-full"
                  >
                    <ListPlus className="h-4 w-4" />
                    <span>Save</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleShare()}
                    className="gap-1.5 rounded-full"
                  >
                    <Share2 className="h-4 w-4" />
                    Share
                  </Button>
                  {transcriptQuery.data?.transcript?.captionsUrl && (
                    <Button
                      type="button"
                      variant={captionsEnabled ? "default" : "outline"}
                      size="sm"
                      aria-pressed={captionsEnabled}
                      onClick={() => setCaptionsEnabled((prev) => !prev)}
                      className="gap-1.5 rounded-full"
                    >
                      <Subtitles className="h-4 w-4" />
                      <span>{captionsEnabled ? "CC On" : "CC"}</span>
                    </Button>
                  )}
                  {!video.isOwner && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleOpenReportDialog}
                      className="gap-1.5 rounded-full"
                    >
                      <Flag className="h-4 w-4" />
                      Report
                    </Button>
                  )}
                  {video.isOwner && (
                    <Button asChild variant="secondary" size="sm" className="gap-1.5 rounded-full">
                      <Link href="/studio">
                        <LayoutDashboard className="h-4 w-4" />
                        Manage
                      </Link>
                    </Button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <Link
                  href={`/channel/${video.channelHandle}`}
                  className="flex items-center gap-3 group"
                >
                  <Avatar className="h-10 w-10 border border-border">
                    {video.channelAvatarUrl && (
                      <AvatarImage src={video.channelAvatarUrl} alt={video.channelName} />
                    )}
                    <AvatarFallback className="bg-primary text-primary-foreground text-xs font-bold">
                      {channelInitials || "MT"}
                    </AvatarFallback>
                  </Avatar>
                  <div>
                    <div className="text-sm font-semibold text-foreground group-hover:text-primary">
                      {video.channelName}
                    </div>
                    <div className="text-xs text-muted-foreground">@{video.channelHandle}</div>
                  </div>
                </Link>
                <div className="flex items-center gap-2">
                  <SubscribeButton channelHandle={video.channelHandle} showCount />
                  <Button asChild variant="outline" size="sm" className="rounded-full">
                    <Link href={`/channel/${video.channelHandle}`}>View Channel</Link>
                  </Button>
                </div>
              </div>

              {video.description && (
                <div className="rounded-lg bg-muted/40 p-3.5 text-sm text-foreground/90 whitespace-pre-wrap leading-relaxed">
                  {video.description}
                </div>
              )}
            </CardContent>
          </Card>

          <VideoIntelligencePanel
            videoPublicId={video.publicId}
            videoStatus={video.status}
            videoLoaded={Boolean(videoQuery.data)}
            isAuthenticated={isAuthenticated}
            currentSeconds={currentPlaybackSeconds}
            onSeekSeconds={handleSeekSeconds}
          />

          <VideoTranscriptPanel
            videoPublicId={video.publicId}
            isLoading={transcriptQuery.isLoading}
            isError={transcriptQuery.isError}
            errorMessage={transcriptQuery.error?.message}
            exists={Boolean(transcriptQuery.data?.exists)}
            transcript={transcriptQuery.data?.transcript ?? null}
            segments={transcriptQuery.data?.segments ?? []}
            onSeekSeconds={handleSeekSeconds}
          />

          <VideoComments publicId={video.publicId} />
        </div>

        {/* Up Next Rail */}
        <div className="space-y-3 lg:col-span-4">
          {playlistQueueQuery.data && (
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    <ListVideo className="h-3.5 w-3.5" />
                    {playlistQueueQuery.data.title}
                  </CardTitle>
                  <Link
                    href={`/playlists/${playlistQueueQuery.data.publicId}`}
                    className="text-[11px] font-semibold text-primary hover:underline"
                  >
                    View all
                  </Link>
                </div>
              </CardHeader>
              <CardContent className="max-h-72 space-y-2 overflow-y-auto">
                {playlistQueueQuery.data.items.map((item, idx) => {
                  const isCurrent = item.video.publicId === video.publicId;
                  return (
                    <Link
                      key={item.id}
                      href={`/watch/${item.video.publicId}?list=${playlistQueueQuery.data!.publicId}`}
                      className={`flex items-center gap-2.5 rounded-lg p-1.5 transition-colors ${
                        isCurrent ? "bg-accent text-accent-foreground" : "hover:bg-muted/60"
                      }`}
                    >
                      <span className="w-4 shrink-0 text-center text-[11px] font-semibold text-muted-foreground">
                        {idx + 1}
                      </span>
                      <div className="relative aspect-video w-20 shrink-0 overflow-hidden rounded bg-muted">
                        {item.video.thumbnailUrl ? (
                          <img
                            src={item.video.thumbnailUrl}
                            alt={item.video.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                            <Play className="h-3.5 w-3.5" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 text-xs font-semibold">{item.video.title}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {item.video.channelName}
                        </p>
                      </div>
                    </Link>
                  );
                })}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Up Next
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {(upNextQuery.data ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No other public videos available yet.
                </p>
              ) : (
                (upNextQuery.data ?? []).map((item) => (
                  <Link
                    key={item.publicId}
                    href={`/watch/${item.publicId}`}
                    className="flex gap-3 rounded-lg p-1.5 transition-colors hover:bg-muted/60"
                  >
                    <div className="relative aspect-video w-32 shrink-0 overflow-hidden rounded-md bg-muted">
                      {item.thumbnailUrl ? (
                        <img
                          src={item.thumbnailUrl}
                          alt={item.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                          <Play className="h-4 w-4" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="line-clamp-2 text-xs font-semibold text-foreground">
                        {item.title}
                      </h3>
                      <p className="mt-1 truncate text-[11px] text-muted-foreground">
                        {item.channelName}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {item.viewsCount.toLocaleString()} views · {item.likesCount.toLocaleString()} likes
                      </p>
                    </div>
                  </Link>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
      <SaveToPlaylistDialog
        open={saveDialogOpen}
        onOpenChange={setSaveDialogOpen}
        videoPublicId={video.publicId}
        videoTitle={video.title}
      />
      <ReportVideoDialog
        open={reportDialogOpen}
        onOpenChange={setReportDialogOpen}
        videoPublicId={video.publicId}
        videoTitle={video.title}
      />
    </div>
  );
}
