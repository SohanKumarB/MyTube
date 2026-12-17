import { EmptyState } from "@/components/common/EmptyState";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  formatAiTimestamp,
  sanitizeUiErrorMessage,
  tokenizeFtsSnippet,
} from "@/lib/aiArtifacts";
import { reconcilePaginatedPage } from "@/lib/pagination";
import {
  applyStudioTranscriptSearchError,
  buildCreatorTranscriptWatchHref,
  createInitialStudioTranscriptSearchState,
  type StudioTranscriptSearchHitItem,
  type StudioTranscriptSearchState,
} from "@/lib/studioAi";
import { trpc } from "@/lib/trpc";
import {
  AlertCircle,
  ExternalLink,
  FileSearch,
  LoaderCircle,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";

export interface StudioTranscriptSearchPanelProps {
  onOpenAiForVideo?: (video: {
    publicId: string;
    title: string;
    status: "ready" | "processing" | "blocked";
  }) => void;
}

const STUDIO_SEARCH_LIMIT = 15;

export function StudioTranscriptSearchPanel({
  onOpenAiForVideo,
}: StudioTranscriptSearchPanelProps) {
  const [searchInput, setSearchInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [searchState, setSearchState] = useState<StudioTranscriptSearchState>(() =>
    createInitialStudioTranscriptSearchState()
  );
  const isAppendingRef = useRef(false);

  const hasQuery = submittedQuery.length > 0;

  const searchQuery = trpc.ai.searchMyTranscripts.useQuery(
    {
      query: submittedQuery,
      limit: STUDIO_SEARCH_LIMIT,
      offset: searchState.offset,
    },
    {
      enabled: hasQuery,
      retry: false,
      staleTime: 10_000,
    }
  );

  useEffect(() => {
    if (!hasQuery || !searchQuery.data) return;
    const incoming = searchQuery.data.items;
    const shouldAppend = isAppendingRef.current;
    isAppendingRef.current = false;

    setSearchState((prev) => {
      const reconciled = reconcilePaginatedPage(
        prev.items,
        incoming,
        prev.offset,
        shouldAppend,
        (hit: StudioTranscriptSearchHitItem) =>
          `${hit.videoPublicId}:${hit.transcriptVersion}:${hit.matchedStartSeconds ?? "none"}`
      );
      return {
        offset: reconciled.shouldResetToFirstPage ? 0 : prev.offset,
        items: reconciled.items,
        appendError: null,
      };
    });
  }, [hasQuery, searchQuery.data]);

  useEffect(() => {
    if (!hasQuery || !searchQuery.isError) return;
    isAppendingRef.current = false;
    const message =
      sanitizeUiErrorMessage(searchQuery.error?.message) ||
      "Could not load more creator transcript results.";
    setSearchState((prev) => applyStudioTranscriptSearchError(prev, message));
  }, [hasQuery, searchQuery.isError, searchQuery.error?.message]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (!trimmed) {
      handleClear();
      return;
    }
    isAppendingRef.current = false;
    if (trimmed === submittedQuery && searchState.offset === 0) {
      setSearchState((prev) => ({ ...prev, appendError: null }));
      void searchQuery.refetch();
    } else {
      setSearchState(createInitialStudioTranscriptSearchState());
      setSubmittedQuery(trimmed);
    }
  };

  const handleClear = () => {
    setSearchInput("");
    setSubmittedQuery("");
    setSearchState(createInitialStudioTranscriptSearchState());
    isAppendingRef.current = false;
  };

  const handleLoadMore = () => {
    if (!searchQuery.data?.hasMore || searchQuery.data.nextOffset === null || searchQuery.isFetching) {
      return;
    }
    const nextOffset = searchQuery.data.nextOffset;
    isAppendingRef.current = true;
    setSearchState((prev) => ({ ...prev, offset: nextOffset, appendError: null }));
  };

  const handleRetryAppend = () => {
    if (searchQuery.isFetching || searchState.offset <= 0) return;
    isAppendingRef.current = true;
    setSearchState((prev) => ({ ...prev, appendError: null }));
    void searchQuery.refetch();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <FileSearch className="h-4 w-4 text-primary" />
          Search Your Transcripts
        </CardTitle>
        <CardDescription>
          Search spoken words and captions across your public, unlisted, and private videos ranked
          by BM25 relevance. Blocked videos are excluded.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1 max-w-xl">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => {
                const next = e.target.value;
                setSearchInput(next);
                if (next.trim() === "" && submittedQuery !== "") {
                  setSubmittedQuery("");
                  setSearchState(createInitialStudioTranscriptSearchState());
                  isAppendingRef.current = false;
                }
              }}
              maxLength={120}
              placeholder="Search keywords spoken in your videos..."
              aria-label="Search your video transcripts"
              className="pl-9 pr-9"
            />
            {(searchInput || submittedQuery) && (
              <button
                type="button"
                onClick={handleClear}
                aria-label="Clear Studio transcript search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <Button
            type="submit"
            disabled={searchInput.trim().length === 0 || searchQuery.isFetching}
            className="gap-1.5"
          >
            {searchQuery.isFetching && !isAppendingRef.current ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            Search Transcripts
          </Button>
        </form>

        {!hasQuery ? (
          <EmptyState
            icon={FileSearch}
            title="Search across your uploaded transcripts"
            description="Enter words or phrases from your videos to jump directly to matching timestamps or manage AI insights."
          />
        ) : searchQuery.isLoading && searchState.items.length === 0 ? (
          <div className="space-y-3">
            <Skeleton className="h-24 w-full rounded-lg" />
            <Skeleton className="h-24 w-full rounded-lg" />
          </div>
        ) : searchQuery.isError && searchState.items.length === 0 ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>
              {sanitizeUiErrorMessage(searchQuery.error?.message) ||
                "Unable to search your transcripts right now."}
            </AlertDescription>
          </Alert>
        ) : searchState.items.length === 0 ? (
          <EmptyState
            icon={FileSearch}
            title={`No transcript matches for “${submittedQuery}”`}
            description="Verify that your videos have saved captions or transcripts, or try another keyword."
          />
        ) : (
          <div className="space-y-3" aria-live="polite">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Showing {searchState.items.length} matching video
                {searchState.items.length === 1 ? "" : "s"}
              </span>
              <span>Sorted by relevance (BM25)</span>
            </div>

            <div className="space-y-2.5">
              {searchState.items.map((hit) => {
                const snippetTokens = tokenizeFtsSnippet(hit.snippet);
                const cueTokens = hit.matchedCueText ? tokenizeFtsSnippet(hit.matchedCueText) : null;
                const watchHref = buildCreatorTranscriptWatchHref(
                  hit.videoPublicId,
                  hit.matchedStartSeconds
                );
                const tsLabel = formatAiTimestamp(hit.matchedStartSeconds);

                return (
                  <div
                    key={`${hit.videoPublicId}:${hit.transcriptVersion}`}
                    className="rounded-lg border border-border bg-card p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <Link
                          href={`/watch/${hit.videoPublicId}`}
                          className="text-sm font-semibold text-foreground hover:text-primary line-clamp-1"
                        >
                          {hit.title}
                        </Link>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="capitalize text-[10px]">
                            {hit.visibility}
                          </Badge>
                          <Badge
                            variant={hit.status === "processing" ? "secondary" : "outline"}
                            className="capitalize text-[10px]"
                          >
                            {hit.status}
                          </Badge>
                          <Badge variant="secondary" className="text-[10px]">
                            {hit.language} · v{hit.transcriptVersion}
                          </Badge>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {onOpenAiForVideo && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              onOpenAiForVideo({
                                publicId: hit.videoPublicId,
                                title: hit.title,
                                status: hit.status,
                              })
                            }
                            className="h-7 gap-1 text-xs"
                          >
                            <Sparkles className="h-3 w-3" />
                            AI Studio
                          </Button>
                        )}
                        <Button asChild size="sm" variant="secondary" className="h-7 gap-1 text-xs">
                          <Link href={watchHref}>
                            {hit.matchedStartSeconds !== null ? (
                              <>
                                <Play className="h-3 w-3" />
                                Jump to {tsLabel}
                              </>
                            ) : (
                              <>
                                <ExternalLink className="h-3 w-3" />
                                Open Video
                              </>
                            )}
                          </Link>
                        </Button>
                      </div>
                    </div>

                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {snippetTokens.map((token, idx) =>
                        token.highlighted ? (
                          <mark
                            key={idx}
                            className="rounded bg-primary/15 px-0.5 font-semibold text-foreground"
                          >
                            {token.text}
                          </mark>
                        ) : (
                          <span key={idx}>{token.text}</span>
                        )
                      )}
                    </p>

                    {cueTokens && hit.matchedStartSeconds !== null && (
                      <div className="flex items-start gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs">
                        <Badge variant="outline" className="shrink-0 font-mono text-[10px] tabular-nums">
                          {tsLabel}
                        </Badge>
                        <span className="text-foreground/90 leading-relaxed">
                          {cueTokens.map((token, idx) =>
                            token.highlighted ? (
                              <mark
                                key={idx}
                                className="rounded bg-primary/15 px-0.5 font-semibold text-foreground"
                              >
                                {token.text}
                              </mark>
                            ) : (
                              <span key={idx}>{token.text}</span>
                            )
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {searchState.appendError ? (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>{searchState.appendError}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={searchQuery.isFetching}
                    onClick={handleRetryAppend}
                    className="h-7 gap-1 text-xs"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Retry
                  </Button>
                </AlertDescription>
              </Alert>
            ) : (
              searchQuery.data?.hasMore && (
                <div className="pt-1 text-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={searchQuery.isFetching}
                    onClick={handleLoadMore}
                    className="gap-1.5 text-xs"
                  >
                    {searchQuery.isFetching && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                    Load More Matches
                  </Button>
                </div>
              )
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
