import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeDate } from "@/lib/format";
import { applyPaginatedDeletion, mergeUniqueByKey, submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { formatDuration } from "@/lib/youtube";
import { Clock, Play, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

const WATCH_LATER_PAGE_SIZE = 12;

export function WatchLaterPanel() {
  const { isAuthenticated, loading } = useAuth();
  const utils = trpc.useUtils();
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [totalCount, setTotalCount] = useState(0);

  const listQuery = trpc.watchLater.list.useQuery(
    { limit: WATCH_LATER_PAGE_SIZE, offset },
    { enabled: isAuthenticated, staleTime: 10_000 }
  );

  type Entry = NonNullable<typeof listQuery.data>["items"][number];
  const [items, setItems] = useState<Entry[]>([]);

  useEffect(() => {
    if (!isAuthenticated) {
      setOffset(0);
      setItems([]);
      setHasMore(false);
      setNextOffset(null);
      setTotalCount(0);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    const page = listQuery.data;
    if (!page) return;
    setTotalCount(page.totalCount);
    setHasMore(page.hasMore);
    setNextOffset(page.nextOffset);
    setItems((prev) =>
      offset === 0
        ? mergeUniqueByKey([], page.items, (item) => item.video.publicId)
        : mergeUniqueByKey(prev, page.items, (item) => item.video.publicId)
    );
  }, [listQuery.data, offset]);

  const removeMutation = trpc.watchLater.remove.useMutation({
    onSuccess: async (res) => {
      const shouldReset = offset > 0;
      setItems(
        (prev) =>
          applyPaginatedDeletion(prev, 0, offset, res.videoPublicId, (entry) => entry.video.publicId)
            .items
      );
      setTotalCount((c) => Math.max(0, c - 1));
      if (shouldReset) {
        void utils.watchLater.list.reset();
        setOffset(0);
      } else {
        await utils.watchLater.list.invalidate();
      }
      await Promise.all([
        utils.watchLater.listVideoIds.invalidate(),
        utils.playlist.saveStateForVideo.invalidate({ videoPublicId: res.videoPublicId }),
      ]);
      toast.success("Removed from Watch Later");
    },
    onError: (err) => toast.error(err.message || "Could not remove video from Watch Later."),
  });

  if (loading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((idx) => (
          <Skeleton key={idx} className="h-28 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <EmptyState
        icon={Clock}
        title="Sign in to access Watch Later"
        description="Save videos from anywhere on MyTube to watch them later in your private queue."
        primaryAction={{ label: "Sign In", href: "/auth" }}
        secondaryAction={{ label: "Explore Videos", href: "/explore" }}
      />
    );
  }

  if (listQuery.isLoading && items.length === 0) {
    return (
      <div className="space-y-3">
        {[1, 2, 3, 4].map((idx) => (
          <Skeleton key={idx} className="h-28 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (listQuery.isError && items.length === 0) {
    return (
      <EmptyState
        icon={Clock}
        title="Could not load Watch Later"
        description={listQuery.error.message || "Please try again."}
        primaryAction={{ label: "Retry", onClick: () => void listQuery.refetch() }}
      />
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        icon={Clock}
        title="Your Watch Later queue is empty"
        description="Save videos from the Home feed, Explore, or the Watch page to revisit them here."
        primaryAction={{ label: "Browse Home Feed", href: "/" }}
        secondaryAction={{ label: "Explore Videos", href: "/explore" }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-xs font-medium text-muted-foreground">
        {totalCount} saved video{totalCount === 1 ? "" : "s"} (private to you)
      </p>

      <div className="space-y-3">
        {items.map((entry) => (
          <Card key={entry.video.publicId} className="overflow-hidden">
            <CardContent className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
                <Link
                  href={`/watch/${entry.video.publicId}`}
                  className="relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-muted sm:w-44"
                >
                  {entry.video.thumbnailUrl ? (
                    <img
                      src={entry.video.thumbnailUrl}
                      alt={entry.video.title}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                      <Play className="h-6 w-6" />
                    </div>
                  )}
                  <span className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                    {formatDuration(entry.video.durationSeconds)}
                  </span>
                </Link>

                <div className="min-w-0 flex-1 space-y-1">
                  <Link href={`/watch/${entry.video.publicId}`}>
                    <h3 className="line-clamp-2 text-sm font-semibold text-foreground hover:text-primary">
                      {entry.video.title}
                    </h3>
                  </Link>
                  <Link
                    href={`/channel/${entry.video.channelHandle}`}
                    className="block truncate text-xs text-muted-foreground hover:text-foreground"
                  >
                    {entry.video.channelName}
                  </Link>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>{entry.video.viewsCount.toLocaleString()} views</span>
                    <span>•</span>
                    <span>Saved {formatRelativeDate(entry.addedAt)}</span>
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link href={`/watch/${entry.video.publicId}`}>Watch</Link>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={removeMutation.isPending}
                  onClick={() =>
                    void submitSafely(() =>
                      removeMutation.mutateAsync({ videoPublicId: entry.video.publicId })
                    )
                  }
                  className="gap-1.5 text-destructive hover:text-destructive"
                  aria-label={`Remove ${entry.video.title} from Watch Later`}
                >
                  <Trash2 className="h-4 w-4" />
                  <span className="sm:hidden">Remove</span>
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {hasMore && nextOffset !== null && (
        <div className="flex justify-center pt-2">
          <Button
            type="button"
            variant="outline"
            disabled={listQuery.isFetching || removeMutation.isPending}
            onClick={() => {
              if (!listQuery.isFetching && nextOffset !== null) {
                setOffset(nextOffset);
              }
            }}
          >
            {listQuery.isFetching ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}
    </div>
  );
}
