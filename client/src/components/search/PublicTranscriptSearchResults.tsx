import { EmptyState } from "@/components/common/EmptyState";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { sanitizeUiErrorMessage } from "@/lib/aiArtifacts";
import {
  MAX_GLOBAL_SEARCH_QUERY_LENGTH,
  applyGlobalTranscriptAppendRetryFailure,
  applyGlobalTranscriptAppendRetryStart,
  applyGlobalTranscriptSearchError,
  buildGlobalTranscriptWatchHref,
  canStartTranscriptLoadMore,
  canStartTranscriptRetryAppend,
  createScopedGlobalTranscriptSearchState,
  formatGlobalTranscriptTimestampLabel,
  isCurrentTranscriptRetryAttempt,
  parseGlobalTranscriptSnippet,
  reconcileGlobalTranscriptSearchPage,
  resolveScopedGlobalTranscriptSearchState,
  type ScopedGlobalTranscriptSearchState,
} from "@/lib/globalSearch";
import { submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import {
  AlertCircle,
  ExternalLink,
  FileSearch,
  LoaderCircle,
  Play,
  RefreshCw,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";

export interface PublicTranscriptSearchResultsProps {
  query: string;
  onSwitchToVideos?: () => void;
}

const GLOBAL_TRANSCRIPT_PAGE_LIMIT = 15;

export function PublicTranscriptSearchResults({
  query,
  onSwitchToVideos,
}: PublicTranscriptSearchResultsProps) {
  const trimmedQuery = query.trim();
  const hasQuery = trimmedQuery.length > 0;
  const isQueryTooLong = trimmedQuery.length > MAX_GLOBAL_SEARCH_QUERY_LENGTH;

  const [scopedState, setScopedState] = useState<ScopedGlobalTranscriptSearchState>(() =>
    createScopedGlobalTranscriptSearchState(trimmedQuery)
  );
  const isAppendingRef = useRef(false);
  const activeQueryRef = useRef(trimmedQuery);
  activeQueryRef.current = trimmedQuery;
  const retryTokenRef = useRef(0);

  const effectiveState = resolveScopedGlobalTranscriptSearchState(scopedState, trimmedQuery);

  useEffect(() => {
    retryTokenRef.current += 1;
    isAppendingRef.current = false;
    setScopedState((prev) =>
      prev.query === trimmedQuery ? prev : createScopedGlobalTranscriptSearchState(trimmedQuery)
    );
  }, [trimmedQuery]);

  useEffect(() => {
    return () => {
      retryTokenRef.current += 1;
      isAppendingRef.current = false;
    };
  }, []);

  const searchQuery = trpc.ai.searchTranscripts.useQuery(
    {
      query: trimmedQuery,
      limit: GLOBAL_TRANSCRIPT_PAGE_LIMIT,
      offset: effectiveState.offset,
    },
    {
      enabled: hasQuery && !isQueryTooLong,
      retry: false,
      staleTime: 10_000,
    }
  );

  useEffect(() => {
    if (!hasQuery || isQueryTooLong || !searchQuery.data) return;
    const incoming = searchQuery.data.items;
    const shouldAppend = isAppendingRef.current;
    isAppendingRef.current = false;

    setScopedState((prev) => {
      const current = resolveScopedGlobalTranscriptSearchState(prev, trimmedQuery);
      return {
        query: trimmedQuery,
        state: reconcileGlobalTranscriptSearchPage(current, incoming, shouldAppend),
      };
    });
  }, [hasQuery, isQueryTooLong, searchQuery.data, searchQuery.dataUpdatedAt, trimmedQuery]);

  useEffect(() => {
    if (!hasQuery || isQueryTooLong || !searchQuery.isError) return;
    isAppendingRef.current = false;
    const message =
      sanitizeUiErrorMessage(searchQuery.error?.message) ||
      "Unable to search public transcripts right now.";
    setScopedState((prev) => {
      const current = resolveScopedGlobalTranscriptSearchState(prev, trimmedQuery);
      return {
        query: trimmedQuery,
        state: applyGlobalTranscriptSearchError(current, message),
      };
    });
  }, [
    hasQuery,
    isQueryTooLong,
    searchQuery.isError,
    searchQuery.error?.message,
    searchQuery.errorUpdatedAt,
    trimmedQuery,
  ]);

  const handleLoadMore = () => {
    if (
      !canStartTranscriptLoadMore({
        hasMore: searchQuery.data?.hasMore,
        nextOffset: searchQuery.data?.nextOffset,
        isFetching: searchQuery.isFetching,
        isAppending: isAppendingRef.current,
      })
    ) {
      return;
    }
    const nextOffset = searchQuery.data!.nextOffset!;
    isAppendingRef.current = true;
    setScopedState((prev) => {
      const current = resolveScopedGlobalTranscriptSearchState(prev, trimmedQuery);
      return {
        query: trimmedQuery,
        state: { ...current, offset: nextOffset, appendError: null },
      };
    });
  };

  const handleRetryAppend = () => {
    if (
      !canStartTranscriptRetryAppend({
        offset: effectiveState.offset,
        isFetching: searchQuery.isFetching,
        isAppending: isAppendingRef.current,
      })
    ) {
      return;
    }

    const targetQuery = trimmedQuery;
    const retryToken = ++retryTokenRef.current;
    isAppendingRef.current = true;
    setScopedState((prev) => applyGlobalTranscriptAppendRetryStart(prev, targetQuery));

    void submitSafely(async () => {
      try {
        const result = await searchQuery.refetch();
        if (
          !isCurrentTranscriptRetryAttempt({
            requestQuery: targetQuery,
            activeQuery: activeQueryRef.current,
            retryToken,
            currentRetryToken: retryTokenRef.current,
          })
        ) {
          return;
        }
        if (result.isError) {
          isAppendingRef.current = false;
          const message =
            sanitizeUiErrorMessage(result.error?.message) ||
            "Unable to search public transcripts right now.";
          setScopedState((prev) =>
            applyGlobalTranscriptAppendRetryFailure(
              prev,
              targetQuery,
              activeQueryRef.current,
              message
            )
          );
          return;
        }
        if (!result.data) {
          isAppendingRef.current = false;
        }
      } catch (err) {
        if (
          !isCurrentTranscriptRetryAttempt({
            requestQuery: targetQuery,
            activeQuery: activeQueryRef.current,
            retryToken,
            currentRetryToken: retryTokenRef.current,
          })
        ) {
          return;
        }
        isAppendingRef.current = false;
        const message =
          sanitizeUiErrorMessage(err instanceof Error ? err.message : null) ||
          "Unable to search public transcripts right now.";
        setScopedState((prev) =>
          applyGlobalTranscriptAppendRetryFailure(
            prev,
            targetQuery,
            activeQueryRef.current,
            message
          )
        );
      }
    });
  };

  if (!hasQuery) {
    return (
      <EmptyState
        icon={FileSearch}
        title="Search spoken words across public videos"
        description="Find exact moments inside creator captions and transcripts, then jump straight to the matching timestamp."
        primaryAction={{ label: "Browse Explore", href: "/explore" }}
        secondaryAction={{ label: "Study Mode", href: "/study" }}
      />
    );
  }

  if (isQueryTooLong) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertDescription>
          Transcript search queries cannot exceed {MAX_GLOBAL_SEARCH_QUERY_LENGTH} characters.
        </AlertDescription>
      </Alert>
    );
  }

  if (searchQuery.isLoading && effectiveState.items.length === 0) {
    return (
      <div className="space-y-3" aria-busy="true">
        {[1, 2, 3].map((idx) => (
          <Skeleton key={idx} className="h-28 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (searchQuery.isError && effectiveState.items.length === 0) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {sanitizeUiErrorMessage(searchQuery.error?.message) ||
              "Unable to search public transcripts right now."}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={searchQuery.isFetching}
            onClick={() => void searchQuery.refetch()}
            className="h-7 gap-1 text-xs"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (effectiveState.items.length === 0) {
    return (
      <EmptyState
        icon={FileSearch}
        title={`No transcript matches found for “${trimmedQuery}”`}
        description="Only public, ready videos with uploaded transcripts appear here. Try different keywords or search video titles instead."
        primaryAction={
          onSwitchToVideos
            ? { label: "Search Videos", onClick: onSwitchToVideos }
            : { label: "Browse Explore", href: "/explore" }
        }
        secondaryAction={{ label: "Browse Explore", href: "/explore" }}
      />
    );
  }

  return (
    <div className="space-y-4" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <Badge variant="secondary">
          {effectiveState.items.length} matching transcript
          {effectiveState.items.length === 1 ? "" : "s"}
        </Badge>
        <span>Sorted by relevance (BM25)</span>
      </div>

      <div className="space-y-3">
        {effectiveState.items.map((hit) => {
          const watchHref = buildGlobalTranscriptWatchHref(
            hit.videoPublicId,
            hit.matchedStartSeconds
          );
          const timestampLabel = formatGlobalTranscriptTimestampLabel(hit.matchedStartSeconds);
          const snippetTokens = parseGlobalTranscriptSnippet(hit.snippet);
          const cueTokens = hit.matchedCueText
            ? parseGlobalTranscriptSnippet(hit.matchedCueText)
            : [];

          return (
            <article
              key={`${hit.videoPublicId}:${hit.transcriptVersion}`}
              className="rounded-xl border border-border bg-card p-4 space-y-3 shadow-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <Link
                    href={watchHref}
                    className="block text-base font-semibold text-foreground hover:text-primary line-clamp-1"
                  >
                    {hit.title}
                  </Link>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Link
                      href={`/channel/${hit.channelHandle}`}
                      className="font-medium text-foreground/90 hover:text-primary"
                    >
                      {hit.channelName}
                    </Link>
                    <span>@{hit.channelHandle}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <Badge variant="outline" className="text-[10px]">
                      Public
                    </Badge>
                    <Badge variant="outline" className="text-[10px]">
                      Ready
                    </Badge>
                    <Badge variant="secondary" className="text-[10px]">
                      {hit.language.toUpperCase()} · v{hit.transcriptVersion}
                    </Badge>
                    {timestampLabel !== null && (
                      <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                        {timestampLabel}
                      </Badge>
                    )}
                  </div>
                </div>

                <Button asChild size="sm" variant="secondary" className="shrink-0 gap-1.5 text-xs">
                  <Link href={watchHref}>
                    {timestampLabel !== null ? (
                      <>
                        <Play className="h-3.5 w-3.5" />
                        Jump to {timestampLabel}
                      </>
                    ) : (
                      <>
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open Video
                      </>
                    )}
                  </Link>
                </Button>
              </div>

              {snippetTokens.length > 0 && (
                <p className="text-sm leading-relaxed text-muted-foreground">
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
              )}

              {cueTokens.length > 0 && timestampLabel !== null && (
                <Link
                  href={watchHref}
                  className="flex items-start gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs hover:bg-muted/70 transition-colors"
                >
                  <Badge variant="outline" className="shrink-0 font-mono text-[10px] tabular-nums">
                    {timestampLabel}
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
                </Link>
              )}
            </article>
          );
        })}
      </div>

      {effectiveState.appendError ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{effectiveState.appendError}</span>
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
  );
}
