import { useAuth } from "@/_core/hooks/useAuth";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeDate } from "@/lib/format";
import {
  applyPaginatedDeletion,
  mergeUniqueByKey,
  planHistorySearchSubmit,
  submitSafely,
} from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { buildWatchHref } from "@/lib/playbackPrefs";
import { formatDuration } from "@/lib/youtube";
import { History, Play, Search, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

const HISTORY_PAGE_SIZE = 15;

export default function HistoryPage() {
  const { isAuthenticated, loading } = useAuth();
  const utils = trpc.useUtils();
  const [searchInput, setSearchInput] = useState("");
  const [activeSearch, setActiveSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);

  const historyQuery = trpc.history.list.useQuery(
    {
      search: activeSearch || undefined,
      limit: HISTORY_PAGE_SIZE,
      offset,
    },
    { enabled: isAuthenticated, staleTime: 10_000 }
  );

  type HistoryEntry = NonNullable<typeof historyQuery.data>["items"][number];
  const [entries, setEntries] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    if (!isAuthenticated) {
      setOffset(0);
      setEntries([]);
      setHasMore(false);
      setNextOffset(null);
      setTotalCount(0);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    const page = historyQuery.data;
    if (!page) return;
    setTotalCount(page.totalCount);
    setHasMore(page.hasMore);
    setNextOffset(page.nextOffset);
    setEntries((prev) =>
      offset === 0
        ? mergeUniqueByKey([], page.items, (item) => item.video.publicId)
        : mergeUniqueByKey(prev, page.items, (item) => item.video.publicId)
    );
  }, [historyQuery.data, offset]);

  const removeMutation = trpc.history.removeEntry.useMutation({
    onSuccess: async (res) => {
      const shouldReset = offset > 0;
      setEntries(
        (prev) =>
          applyPaginatedDeletion(prev, 0, offset, res.videoPublicId, (item) => item.video.publicId)
            .items
      );
      setTotalCount((c) => Math.max(0, c - 1));
      if (shouldReset) {
        void utils.history.list.reset();
        setOffset(0);
      } else {
        await utils.history.list.invalidate();
      }
      toast.success("Removed from watch history");
    },
    onError: (err) => toast.error(err.message || "Could not remove history entry."),
  });

  const clearMutation = trpc.history.clearAll.useMutation({
    onSuccess: async () => {
      setEntries([]);
      setTotalCount(0);
      setHasMore(false);
      setNextOffset(null);
      setOffset(0);
      setClearDialogOpen(false);
      await utils.history.list.invalidate();
      toast.success("Watch history cleared");
    },
    onError: (err) => toast.error(err.message || "Could not clear watch history."),
  });

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const plan = planHistorySearchSubmit(activeSearch, offset, searchInput);
    if (plan.shouldResetEntries) {
      setEntries([]);
    }
    if (offset !== plan.nextOffset) {
      setOffset(plan.nextOffset);
    }
    if (activeSearch !== plan.nextSearch) {
      setActiveSearch(plan.nextSearch);
    }
    if (plan.shouldRefetch) {
      void historyQuery.refetch();
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Library"
        title="Watch History"
        description="Resume videos you recently watched across MyTube."
        actions={
          isAuthenticated && entries.length > 0 ? (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-destructive hover:text-destructive"
              onClick={() => setClearDialogOpen(true)}
            >
              <Trash2 className="h-4 w-4" />
              Clear History
            </Button>
          ) : undefined
        }
      />

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((idx) => (
            <Skeleton key={idx} className="h-28 w-full rounded-xl" />
          ))}
        </div>
      ) : !isAuthenticated ? (
        <EmptyState
          icon={History}
          title="Sign in to view watch history"
          description="Your viewing history is private to your account and synced across sessions."
          primaryAction={{ label: "Sign In", href: "/auth" }}
          secondaryAction={{ label: "Explore Videos", href: "/explore" }}
        />
      ) : (
        <>
          <form onSubmit={handleSearchSubmit} className="flex max-w-md items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search watch history..."
                className="pl-9 pr-8"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    if (activeSearch) {
                      setOffset(0);
                      setEntries([]);
                      setActiveSearch("");
                    }
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label="Clear history filter"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <Button type="submit" variant="secondary" size="sm">
              Filter
            </Button>
          </form>

          {historyQuery.isLoading && entries.length === 0 ? (
            <div className="space-y-3">
              {[1, 2, 3, 4].map((idx) => (
                <Skeleton key={idx} className="h-28 w-full rounded-xl" />
              ))}
            </div>
          ) : historyQuery.isError && entries.length === 0 ? (
            <EmptyState
              icon={History}
              title="Could not load watch history"
              description={historyQuery.error.message || "Please try again."}
              primaryAction={{ label: "Retry", onClick: () => void historyQuery.refetch() }}
            />
          ) : entries.length === 0 ? (
            <EmptyState
              icon={History}
              title={activeSearch ? "No matching history entries" : "No watch history recorded yet"}
              description={
                activeSearch
                  ? `No watched videos matched “${activeSearch}”.`
                  : "Videos you watch while signed in appear here in reverse chronological order."
              }
              primaryAction={
                activeSearch
                  ? {
                      label: "Clear Filter",
                      onClick: () => {
                        setSearchInput("");
                        setActiveSearch("");
                        setOffset(0);
                      },
                    }
                  : { label: "Explore Videos", href: "/explore" }
              }
              secondaryAction={{ label: "Open Study Mode", href: "/study" }}
            />
          ) : (
            <div className="space-y-4">
              <p className="text-xs font-medium text-muted-foreground">
                {totalCount} video{totalCount === 1 ? "" : "s"} in history
                {activeSearch ? ` matching “${activeSearch}”` : ""}
              </p>

              <div className="space-y-3">
                {entries.map((entry) => {
                  const pct =
                    entry.video.durationSeconds > 0 && entry.progressSeconds > 0
                      ? Math.min(
                          100,
                          Math.round((entry.progressSeconds / entry.video.durationSeconds) * 100)
                        )
                      : 0;
                  const watchHref = buildWatchHref(entry.video.publicId, {
                    resumeSeconds: entry.progressSeconds,
                    durationSeconds: entry.video.durationSeconds,
                  });

                  return (
                    <Card key={entry.video.publicId} className="overflow-hidden">
                      <CardContent className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
                          <Link
                            href={watchHref}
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
                            {pct > 0 && (
                              <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/50">
                                <div
                                  className="h-full bg-primary"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            )}
                          </Link>

                          <div className="min-w-0 flex-1 space-y-1">
                            <Link href={watchHref}>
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
                              <span>Watched {formatRelativeDate(entry.watchedAt)}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center justify-end gap-2">
                          <Button asChild variant="outline" size="sm">
                            <Link href={watchHref}>Resume</Link>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={removeMutation.isPending}
                            onClick={() =>
                              void submitSafely(() =>
                                removeMutation.mutateAsync({
                                  videoPublicId: entry.video.publicId,
                                })
                              )
                            }
                            aria-label={`Remove ${entry.video.title} from watch history`}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>

              {hasMore && nextOffset !== null && (
                <div className="flex justify-center pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={historyQuery.isFetching || removeMutation.isPending}
                    onClick={() => {
                      if (!historyQuery.isFetching && nextOffset !== null) {
                        setOffset(nextOffset);
                      }
                    }}
                  >
                    {historyQuery.isFetching ? "Loading..." : "Load more history"}
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <AlertDialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear all watch history?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently clears your entire watch history from MyTube. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={clearMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={clearMutation.isPending}
              onClick={(e) => {
                e.preventDefault();
                void submitSafely(() => clearMutation.mutateAsync());
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {clearMutation.isPending ? "Clearing..." : "Clear History"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
