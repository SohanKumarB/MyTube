import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { VideoCard, VideoGridSkeleton } from "@/components/video/VideoCard";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatRelativeDate } from "@/lib/format";
import { mergeUniqueByKey } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { AlertCircle, PlaySquare } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";

const FEED_PAGE_SIZE = 12;

export default function SubscriptionsPage() {
  const { isAuthenticated, loading } = useAuth();
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);

  const channelsQuery = trpc.subscription.listChannels.useQuery(undefined, {
    enabled: isAuthenticated,
    staleTime: 15_000,
  });

  const feedQuery = trpc.subscription.feed.useQuery(
    { limit: FEED_PAGE_SIZE, offset },
    { enabled: isAuthenticated, staleTime: 15_000 }
  );

  type FeedVideo = NonNullable<typeof feedQuery.data>["items"][number];
  const [videos, setVideos] = useState<FeedVideo[]>([]);

  useEffect(() => {
    if (!isAuthenticated) {
      setOffset(0);
      setVideos([]);
      setHasMore(false);
      setNextOffset(null);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    const page = feedQuery.data;
    if (!page) return;
    setHasMore(page.hasMore);
    setNextOffset(page.nextOffset);
    setVideos((prev) =>
      offset === 0
        ? mergeUniqueByKey([], page.items, (v) => v.publicId)
        : mergeUniqueByKey(prev, page.items, (v) => v.publicId)
    );
  }, [feedQuery.data, offset]);

  if (loading) {
    return <VideoGridSkeleton count={6} />;
  }

  if (!isAuthenticated) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Following"
          title="Subscriptions"
          description="Latest uploads from creators you follow."
        />
        <EmptyState
          icon={PlaySquare}
          title="Sign in to view your subscriptions"
          description="Subscribe to creators to see their newest uploads in your personalized feed."
          primaryAction={{ label: "Sign In", href: "/auth" }}
          secondaryAction={{ label: "Explore Videos", href: "/explore" }}
        />
      </div>
    );
  }

  const subscribedChannels = channelsQuery.data ?? [];
  const isInitialLoading = (feedQuery.isLoading && videos.length === 0) || channelsQuery.isLoading;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Following"
        title="Subscriptions"
        description="Latest uploads from creators you subscribe to."
        actions={
          subscribedChannels.length > 0 ? (
            <Badge variant="secondary">
              {subscribedChannels.length} channel{subscribedChannels.length === 1 ? "" : "s"}
            </Badge>
          ) : undefined
        }
      />

      {subscribedChannels.length > 0 && (
        <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
          {subscribedChannels.map((ch) => (
            <Link
              key={ch.channelId}
              href={`/channel/${ch.handle}`}
              className="flex shrink-0 items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:border-primary/60 hover:bg-accent/50 transition-colors"
            >
              <Avatar className="h-6 w-6 border border-border">
                {ch.avatarUrl && <AvatarImage src={ch.avatarUrl} alt={ch.displayName} />}
                <AvatarFallback className="bg-secondary text-[10px] font-bold">
                  {ch.displayName.slice(0, 2).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <span>{ch.displayName}</span>
            </Link>
          ))}
        </div>
      )}

      {isInitialLoading ? (
        <VideoGridSkeleton count={6} />
      ) : channelsQuery.isError || (feedQuery.isError && videos.length === 0) ? (
        <EmptyState
          icon={AlertCircle}
          title="Could not load subscriptions"
          description={
            channelsQuery.error?.message ||
            feedQuery.error?.message ||
            "Something went wrong while loading your subscription feed."
          }
          primaryAction={{
            label: "Try Again",
            onClick: () => {
              if (channelsQuery.isError) void channelsQuery.refetch();
              if (feedQuery.isError) void feedQuery.refetch();
            },
          }}
          secondaryAction={{ label: "Explore Videos", href: "/explore" }}
        />
      ) : subscribedChannels.length === 0 ? (
        <EmptyState
          icon={PlaySquare}
          title="You have no channel subscriptions yet"
          description="Subscribe to creator channels to see their latest uploads in a chronological feed."
          primaryAction={{ label: "Explore Creators", href: "/explore" }}
          secondaryAction={{ label: "Browse Home", href: "/" }}
        />
      ) : videos.length === 0 ? (
        <EmptyState
          icon={PlaySquare}
          title="No videos from your subscriptions yet"
          description="The channels you follow haven’t published public videos yet."
          primaryAction={{ label: "Explore Videos", href: "/explore" }}
        />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {videos.map((video) => (
              <VideoCard
                key={video.publicId}
                video={{
                  publicId: video.publicId,
                  title: video.title,
                  thumbnailUrl: video.thumbnailUrl,
                  durationSeconds: video.durationSeconds,
                  viewsCount: video.viewsCount,
                  likesCount: video.likesCount,
                  commentsCount: video.commentsCount,
                  channelHandle: video.channelHandle,
                  channelName: video.channelName,
                  channelAvatarUrl: video.channelAvatarUrl,
                  createdAtLabel: formatRelativeDate(video.createdAt),
                }}
              />
            ))}
          </div>

          {feedQuery.isError && videos.length > 0 && (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-center text-sm text-destructive sm:flex-row">
              <span>{feedQuery.error?.message || "Failed to load more videos."}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void feedQuery.refetch()}
                disabled={feedQuery.isFetching}
              >
                Retry
              </Button>
            </div>
          )}

          {hasMore && nextOffset !== null && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (!feedQuery.isFetching && nextOffset !== null) {
                    setOffset(nextOffset);
                  }
                }}
                disabled={feedQuery.isFetching}
              >
                {feedQuery.isFetching ? "Loading..." : "Load more videos"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
