import { useAuth } from "@/_core/hooks/useAuth";
import { AIStatusBanner } from "@/components/common/AIStatusBanner";
import { EmptyState } from "@/components/common/EmptyState";
import { SubscribeButton } from "@/components/video/SubscribeButton";
import { VideoComments } from "@/components/video/VideoComments";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeDate } from "@/lib/format";
import { trpc } from "@/lib/trpc";
import { formatDuration } from "@/lib/youtube";
import {
  ArrowLeft,
  Eye,
  EyeOff,
  Globe,
  LayoutDashboard,
  Lock,
  Play,
  Share2,
  ThumbsUp,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { toast } from "sonner";

export default function WatchPage() {
  const params = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const { isAuthenticated } = useAuth();
  const utils = trpc.useUtils();
  const publicId = params.id ?? "";
  const countedForRef = useRef<string | null>(null);
  const [liveViews, setLiveViews] = useState<number | null>(null);

  const videoQuery = trpc.video.getById.useQuery(
    { publicId },
    { enabled: Boolean(publicId), retry: false }
  );
  const likeStateQuery = trpc.engagement.getLikeState.useQuery(
    { publicId },
    { enabled: Boolean(publicId) && Boolean(videoQuery.data), retry: false }
  );
  const upNextQuery = trpc.video.listFeed.useQuery(
    { excludePublicId: publicId, sort: "recent", limit: 8 },
    { enabled: Boolean(publicId) }
  );

  const incrementViewMutation = trpc.video.incrementView.useMutation({
    onSuccess: (data) => setLiveViews(data.viewsCount),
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
    countedForRef.current = null;
    setLiveViews(null);
  }, [publicId]);

  const handleFirstPlay = () => {
    if (!publicId || countedForRef.current === publicId) return;
    countedForRef.current = publicId;
    incrementViewMutation.mutate({ publicId });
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
    return (
      <div className="mx-auto max-w-xl py-8 space-y-4">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href="/">
            <ArrowLeft className="h-4 w-4" />
            Back to Home
          </Link>
        </Button>
        <EmptyState
          icon={isForbidden ? Lock : EyeOff}
          title={isForbidden ? "This video is private" : "Video not found"}
          description={
            isForbidden
              ? "Only the video owner can watch this private video."
              : "This video may have been deleted or the link is incorrect."
          }
          primaryAction={{ label: "Browse Home Feed", href: "/" }}
          secondaryAction={isForbidden ? { label: "Sign In", href: "/auth" } : undefined}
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
              key={video.publicId}
              src={video.videoUrl}
              poster={video.thumbnailUrl ?? undefined}
              controls
              playsInline
              preload="metadata"
              onPlay={handleFirstPlay}
              className="aspect-video w-full bg-black"
            />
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
                    variant="outline"
                    size="sm"
                    onClick={() => void handleShare()}
                    className="gap-1.5 rounded-full"
                  >
                    <Share2 className="h-4 w-4" />
                    Share
                  </Button>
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

          <VideoComments publicId={video.publicId} />

          <AIStatusBanner />
        </div>

        {/* Up Next Rail */}
        <div className="space-y-3 lg:col-span-4">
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
    </div>
  );
}
