import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  formatAiTimestamp,
  sanitizeUiErrorMessage,
  tokenizeFtsSnippet,
} from "@/lib/aiArtifacts";
import { reconcilePaginatedPage } from "@/lib/pagination";
import {
  applyTranscriptSearchError,
  createInitialTranscriptSearchState,
  type TranscriptSearchPaginationState,
} from "@/lib/watchIntelligence";
import { trpc } from "@/lib/trpc";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  FileText,
  LoaderCircle,
  RefreshCw,
  Search,
  Subtitles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export interface TranscriptSegmentItem {
  cueIndex: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface VideoTranscriptSummary {
  sourceType: string;
  language: string;
  version: number;
  hasTimestamps: boolean;
  cueCount: number;
  wordCount: number;
  fullText: string;
}

export interface VideoTranscriptPanelProps {
  videoPublicId?: string;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  exists: boolean;
  transcript: VideoTranscriptSummary | null;
  segments: TranscriptSegmentItem[];
  onSeekSeconds?: (seconds: number) => void;
}

interface SearchHitRow {
  cueIndex: number | null;
  startMs: number | null;
  endMs: number | null;
  snippet: string;
}

const SEARCH_PAGE_LIMIT = 15;

function getSourceBadgeLabel(sourceType: string): string {
  switch (sourceType) {
    case "creator_vtt":
      return "Creator WebVTT";
    case "creator_srt":
      return "Creator SRT";
    case "creator_text":
      return "Creator Transcript";
    case "provider_stt":
      return "Auto Transcript";
    default:
      return "Transcript";
  }
}

export function VideoTranscriptPanel({
  videoPublicId,
  isLoading,
  isError,
  errorMessage,
  exists,
  transcript,
  segments,
  onSeekSeconds,
}: VideoTranscriptPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [searchState, setSearchState] = useState<TranscriptSearchPaginationState>(() =>
    createInitialTranscriptSearchState()
  );
  const isAppendingRef = useRef(false);

  useEffect(() => {
    setSearchInput("");
    setSubmittedQuery("");
    setSearchState(createInitialTranscriptSearchState());
    isAppendingRef.current = false;
  }, [videoPublicId, transcript?.version]);

  const useServerSearch = Boolean(videoPublicId) && submittedQuery.length > 0;

  const searchQuery = trpc.ai.searchVideoTranscript.useQuery(
    {
      publicId: videoPublicId ?? "",
      query: submittedQuery,
      limit: SEARCH_PAGE_LIMIT,
      offset: searchState.offset,
    },
    {
      enabled: expanded && useServerSearch,
      retry: false,
      staleTime: 10_000,
    }
  );

  useEffect(() => {
    if (!useServerSearch || !searchQuery.data) return;
    const incoming = searchQuery.data.items;
    const shouldAppend = isAppendingRef.current;
    isAppendingRef.current = false;

    setSearchState((prev) => {
      const reconciled = reconcilePaginatedPage(
        prev.items,
        incoming,
        prev.offset,
        shouldAppend,
        (hit) => `${hit.cueIndex ?? "plain"}:${hit.startMs ?? "none"}:${hit.snippet}`
      );
      return {
        offset: reconciled.shouldResetToFirstPage ? 0 : prev.offset,
        items: reconciled.items,
        appendError: null,
      };
    });
  }, [useServerSearch, searchQuery.data]);

  useEffect(() => {
    if (!useServerSearch || !searchQuery.isError) return;
    isAppendingRef.current = false;
    const message =
      sanitizeUiErrorMessage(searchQuery.error?.message) ||
      "Could not load more transcript matches.";
    setSearchState((prev) => applyTranscriptSearchError(prev, message));
  }, [useServerSearch, searchQuery.isError, searchQuery.error?.message]);

  const filteredSegments = useMemo(() => {
    if (useServerSearch) return segments;
    const q = searchInput.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter((seg) => seg.text.toLowerCase().includes(q));
  }, [segments, searchInput, useServerSearch]);

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-4">
          <Skeleton className="h-10 w-full rounded-lg" />
        </CardContent>
      </Card>
    );
  }

  if (isError) {
    return (
      <Card>
        <CardContent className="p-4 text-xs text-destructive">
          {errorMessage || "Unable to load transcript for this video."}
        </CardContent>
      </Card>
    );
  }

  if (!exists || !transcript) {
    return (
      <Card>
        <CardHeader className="py-3.5 px-5">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <FileText className="h-4 w-4 text-muted-foreground" />
              Transcript &amp; Captions
            </CardTitle>
            <Badge variant="outline" className="text-[11px]">
              Not Added
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            The creator has not uploaded captions or a transcript for this video yet.
          </p>
        </CardHeader>
      </Card>
    );
  }

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (!trimmed) {
      handleClearSearch();
      return;
    }
    if (!videoPublicId) return;
    setExpanded(true);
    isAppendingRef.current = false;
    if (trimmed === submittedQuery && searchState.offset === 0) {
      setSearchState((prev) => ({ ...prev, appendError: null }));
      void searchQuery.refetch();
    } else {
      setSearchState(createInitialTranscriptSearchState());
      setSubmittedQuery(trimmed);
    }
  };

  const handleClearSearch = () => {
    setSearchInput("");
    setSubmittedQuery("");
    setSearchState(createInitialTranscriptSearchState());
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

  const handleRetryLoadMore = () => {
    if (searchQuery.isFetching || searchState.offset <= 0) return;
    isAppendingRef.current = true;
    setSearchState((prev) => ({ ...prev, appendError: null }));
    void searchQuery.refetch();
  };

  return (
    <Card>
      <CardHeader className="py-3.5 px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              {transcript.hasTimestamps ? (
                <Subtitles className="h-4 w-4 text-primary" />
              ) : (
                <FileText className="h-4 w-4 text-primary" />
              )}
              Transcript
            </CardTitle>
            <Badge variant="secondary" className="text-[11px]">
              {getSourceBadgeLabel(transcript.sourceType)}
            </Badge>
            <Badge variant="outline" className="text-[11px]">
              {transcript.language} · {transcript.wordCount.toLocaleString()} words
            </Badge>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            className="gap-1 text-xs"
            aria-expanded={expanded}
          >
            {expanded ? "Hide" : "Show"} Transcript
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="space-y-3 border-t border-border pt-3 px-5 pb-4">
          {videoPublicId ? (
            <form onSubmit={handleSubmitSearch} className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="watch-transcript-search-input"
                  name="transcriptQuery"
                  value={searchInput}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSearchInput(nextVal);
                    if (nextVal.trim() === "" && submittedQuery !== "") {
                      setSubmittedQuery("");
                      setSearchState(createInitialTranscriptSearchState());
                      isAppendingRef.current = false;
                    }
                  }}
                  maxLength={120}
                  placeholder="Search inside transcript..."
                  aria-label="Search inside transcript"
                  className="h-8 pl-8 pr-8 text-xs"
                />
                {(searchInput || submittedQuery) && (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    aria-label="Clear transcript search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={searchInput.trim().length === 0 || searchQuery.isFetching}
                className="h-8 gap-1 text-xs"
              >
                {searchQuery.isFetching && !isAppendingRef.current ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                Search
              </Button>
            </form>
          ) : (
            transcript.hasTimestamps &&
            segments.length > 0 && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="watch-transcript-filter-input"
                  name="transcriptFilter"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Filter transcript cues..."
                  aria-label="Filter transcript cues"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            )
          )}

          {useServerSearch ? (
            <div className="space-y-2.5" aria-live="polite">
              {searchQuery.isLoading && searchState.items.length === 0 ? (
                <div className="space-y-2">
                  <Skeleton className="h-9 w-full rounded-md" />
                  <Skeleton className="h-9 w-full rounded-md" />
                </div>
              ) : searchQuery.isError && searchState.items.length === 0 ? (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    {sanitizeUiErrorMessage(searchQuery.error?.message) ||
                      "Could not search this transcript right now."}
                  </AlertDescription>
                </Alert>
              ) : searchState.items.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  No transcript matches found for &ldquo;{submittedQuery}&rdquo;.
                </p>
              ) : (
                <>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>
                      Showing {searchState.items.length} match{searchState.items.length === 1 ? "" : "es"} for
                      &ldquo;{submittedQuery}&rdquo;
                    </span>
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      className="font-medium text-primary hover:underline"
                    >
                      Show full transcript
                    </button>
                  </div>
                  <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                    {searchState.items.map((hit, idx) => {
                      const tokens = tokenizeFtsSnippet(hit.snippet);
                      const startSecs =
                        hit.startMs !== null ? Math.max(0, Math.floor(hit.startMs / 1_000)) : null;
                      return (
                        <div
                          key={`${hit.cueIndex ?? "plain"}-${hit.startMs ?? idx}-${idx}`}
                          className="flex items-start gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
                        >
                          {startSecs !== null ? (
                            <button
                              type="button"
                              onClick={() => onSeekSeconds?.(startSecs)}
                              className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary tabular-nums hover:bg-primary hover:text-primary-foreground transition-colors"
                              title={`Jump to ${formatAiTimestamp(startSecs)}`}
                            >
                              {formatAiTimestamp(startSecs)}
                            </button>
                          ) : (
                            <Badge variant="outline" className="shrink-0 text-[10px]">
                              Excerpt
                            </Badge>
                          )}
                          <p className="min-w-0 flex-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
                            {tokens.map((token, tIdx) =>
                              token.highlighted ? (
                                <mark
                                  key={tIdx}
                                  className="rounded bg-primary/15 px-0.5 font-semibold text-foreground"
                                >
                                  {token.text}
                                </mark>
                              ) : (
                                <span key={tIdx}>{token.text}</span>
                              )
                            )}
                          </p>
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
                          variant="outline"
                          size="sm"
                          disabled={searchQuery.isFetching}
                          onClick={handleRetryLoadMore}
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
                          variant="outline"
                          size="sm"
                          disabled={searchQuery.isFetching}
                          onClick={handleLoadMore}
                          className="h-7 gap-1.5 text-xs"
                        >
                          {searchQuery.isFetching && (
                            <LoaderCircle className="h-3 w-3 animate-spin" />
                          )}
                          Load More Matches
                        </Button>
                      </div>
                    )
                  )}
                </>
              )}
            </div>
          ) : transcript.hasTimestamps && segments.length > 0 ? (
            filteredSegments.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No transcript lines match &ldquo;{searchInput}&rdquo;.
              </p>
            ) : (
              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {filteredSegments.map((seg) => {
                  const startSecs = Math.floor(seg.startMs / 1_000);
                  const tsLabel = formatAiTimestamp(startSecs);
                  return (
                    <div
                      key={seg.cueIndex}
                      className="flex items-start gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
                    >
                      <button
                        type="button"
                        onClick={() => onSeekSeconds?.(startSecs)}
                        className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary tabular-nums hover:bg-primary hover:text-primary-foreground transition-colors"
                        title={`Jump to ${tsLabel}`}
                      >
                        {tsLabel}
                      </button>
                      <p className="min-w-0 flex-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
                        {seg.text}
                      </p>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="max-h-72 overflow-y-auto rounded-lg bg-muted/40 p-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
              {transcript.fullText}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
