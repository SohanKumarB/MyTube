import { formatAiTimestamp, tokenizeFtsSnippet, type SnippetToken } from "./aiArtifacts";
import { reconcilePaginatedPage } from "./pagination";

export type GlobalSearchScope = "videos" | "transcripts";

export const MAX_GLOBAL_SEARCH_QUERY_LENGTH = 120;

export interface ParsedGlobalSearchParams {
  query: string;
  trimmedQuery: string;
  scope: GlobalSearchScope;
}

export interface GlobalTranscriptSearchHit {
  videoPublicId: string;
  title: string;
  channelHandle: string;
  channelName: string;
  language: string;
  transcriptVersion: number;
  snippet: string;
  matchedStartSeconds: number | null;
  matchedCueText: string | null;
}

export interface GlobalTranscriptSearchState {
  offset: number;
  items: GlobalTranscriptSearchHit[];
  appendError: string | null;
}

export interface ScopedGlobalTranscriptSearchState {
  query: string;
  state: GlobalTranscriptSearchState;
}

/**
 * Parses `q` and `scope` query parameters from Wouter's `useSearch()` or a search string,
 * falling back safely to `videos` when `scope` is missing or unrecognized.
 */
export function parseGlobalSearchParams(search: string): ParsedGlobalSearchParams {
  const normalizedSearch = search.startsWith("?") ? search.slice(1) : search;
  const params = new URLSearchParams(normalizedSearch);
  const query = params.get("q") ?? "";
  const rawScope = params.get("scope")?.trim().toLowerCase();
  const scope: GlobalSearchScope = rawScope === "transcripts" ? "transcripts" : "videos";
  return {
    query,
    trimmedQuery: query.trim(),
    scope,
  };
}

/**
 * Builds a `/search` route URL while preserving explicit transcript scope and
 * keeping default video search URLs backward-compatible (`/search?q=...` or `/search`).
 */
export function buildGlobalSearchUrl(options: {
  query?: string;
  scope?: GlobalSearchScope;
}): string {
  const trimmedQuery = (options.query ?? "").trim();
  const scope: GlobalSearchScope = options.scope === "transcripts" ? "transcripts" : "videos";

  const params: string[] = [];
  if (trimmedQuery.length > 0) {
    params.push(`q=${encodeURIComponent(trimmedQuery)}`);
  }
  if (scope === "transcripts") {
    params.push("scope=transcripts");
  }

  return params.length > 0 ? `/search?${params.join("&")}` : "/search";
}

/**
 * Checks whether a matched transcript timestamp is valid (`0` seconds is valid).
 */
export function hasValidTranscriptTimestamp(
  seconds: number | null | undefined
): seconds is number {
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0;
}

/**
 * Builds a WatchPage playback URL anchored to `matchedStartSeconds`, preserving `?t=0`
 * when the match occurs at the start of the video.
 */
export function buildGlobalTranscriptWatchHref(
  videoPublicId: string,
  matchedStartSeconds: number | null | undefined
): string {
  if (hasValidTranscriptTimestamp(matchedStartSeconds)) {
    return `/watch/${videoPublicId}?t=${Math.floor(matchedStartSeconds)}`;
  }
  return `/watch/${videoPublicId}`;
}

export function formatGlobalTranscriptTimestampLabel(
  matchedStartSeconds: number | null | undefined
): string | null {
  if (!hasValidTranscriptTimestamp(matchedStartSeconds)) {
    return null;
  }
  return formatAiTimestamp(matchedStartSeconds);
}

export function getGlobalTranscriptHitKey(hit: GlobalTranscriptSearchHit): string {
  const timestampKey = hasValidTranscriptTimestamp(hit.matchedStartSeconds)
    ? Math.floor(hit.matchedStartSeconds)
    : "none";
  return `${hit.videoPublicId}:${hit.transcriptVersion}:${timestampKey}`;
}

export function createInitialGlobalTranscriptSearchState(): GlobalTranscriptSearchState {
  return {
    offset: 0,
    items: [],
    appendError: null,
  };
}

export function reconcileGlobalTranscriptSearchPage(
  prev: GlobalTranscriptSearchState,
  incomingItems: readonly GlobalTranscriptSearchHit[],
  isAppendRequest: boolean
): GlobalTranscriptSearchState {
  const reconciled = reconcilePaginatedPage(
    prev.items,
    incomingItems,
    prev.offset,
    isAppendRequest,
    getGlobalTranscriptHitKey
  );

  return {
    offset: reconciled.shouldResetToFirstPage ? 0 : prev.offset,
    items: reconciled.items,
    appendError: null,
  };
}

/**
 * Preserves previously loaded transcript search items when a Load More (`offset > 0`)
 * request fails so inline Retry can recover without discarding earlier pages.
 */
export function applyGlobalTranscriptSearchError(
  prev: GlobalTranscriptSearchState,
  errorMessage: string
): GlobalTranscriptSearchState {
  if (prev.offset === 0 || prev.items.length === 0) {
    return prev;
  }
  return {
    ...prev,
    appendError: errorMessage,
  };
}

export function parseGlobalTranscriptSnippet(snippet: string | null | undefined): SnippetToken[] {
  return tokenizeFtsSnippet(snippet);
}

export function isValidGlobalSearchQuery(rawQuery: string): boolean {
  const len = rawQuery.trim().length;
  return len >= 1 && len <= MAX_GLOBAL_SEARCH_QUERY_LENGTH;
}

export function createScopedGlobalTranscriptSearchState(
  query: string
): ScopedGlobalTranscriptSearchState {
  return {
    query,
    state: createInitialGlobalTranscriptSearchState(),
  };
}

export function resolveScopedGlobalTranscriptSearchState(
  scoped: ScopedGlobalTranscriptSearchState,
  activeQuery: string
): GlobalTranscriptSearchState {
  return scoped.query === activeQuery ? scoped.state : createInitialGlobalTranscriptSearchState();
}

export function canStartTranscriptLoadMore(options: {
  hasMore: boolean | undefined;
  nextOffset: number | null | undefined;
  isFetching: boolean;
  isAppending: boolean;
}): boolean {
  return (
    Boolean(options.hasMore) &&
    options.nextOffset !== null &&
    options.nextOffset !== undefined &&
    !options.isFetching &&
    !options.isAppending
  );
}

export function canStartTranscriptRetryAppend(options: {
  offset: number;
  isFetching: boolean;
  isAppending: boolean;
}): boolean {
  return options.offset > 0 && !options.isFetching && !options.isAppending;
}

export function applyGlobalTranscriptAppendRetryStart(
  scoped: ScopedGlobalTranscriptSearchState,
  targetQuery: string
): ScopedGlobalTranscriptSearchState {
  const current = resolveScopedGlobalTranscriptSearchState(scoped, targetQuery);
  if (current.offset <= 0) {
    return scoped;
  }
  return {
    query: targetQuery,
    state: {
      ...current,
      appendError: null,
    },
  };
}

export function applyGlobalTranscriptAppendRetryFailure(
  scoped: ScopedGlobalTranscriptSearchState,
  requestQuery: string,
  activeQuery: string,
  errorMessage: string
): ScopedGlobalTranscriptSearchState {
  if (requestQuery !== activeQuery) {
    return scoped;
  }
  const current = resolveScopedGlobalTranscriptSearchState(scoped, activeQuery);
  return {
    query: activeQuery,
    state: applyGlobalTranscriptSearchError(current, errorMessage),
  };
}

export function isCurrentTranscriptRetryAttempt(options: {
  requestQuery: string;
  activeQuery: string;
  retryToken: number;
  currentRetryToken: number;
}): boolean {
  return (
    options.requestQuery === options.activeQuery &&
    options.retryToken === options.currentRetryToken
  );
}

/**
 * Computes the destination `/search` URL when switching tabs without dropping the active
 * search term.
 */
export function buildScopeSwitchUrl(options: {
  currentSearch: string;
  nextScope: GlobalSearchScope;
  draftQuery?: string;
}): string {
  const parsed = parseGlobalSearchParams(options.currentSearch);
  const effectiveQuery =
    options.draftQuery !== undefined && options.draftQuery.trim().length > 0
      ? options.draftQuery
      : parsed.trimmedQuery;
  return buildGlobalSearchUrl({
    query: effectiveQuery,
    scope: options.nextScope,
  });
}

/**
 * Computes the `/search` destination when submitting from the global AppHeader search bar,
 * preserving `?scope=transcripts` while already searching transcripts.
 */
export function buildHeaderSearchTarget(options: {
  query: string;
  isSearchRoute: boolean;
  currentSearch: string;
}): string {
  const scope = options.isSearchRoute
    ? parseGlobalSearchParams(options.currentSearch).scope
    : "videos";
  return buildGlobalSearchUrl({
    query: options.query,
    scope,
  });
}

/**
 * Determines whether AppHeader's search box should synchronize to the URL query without
 * clobbering active typing or modifying unrelated routes.
 */
export function resolveHeaderSearchInputSync(options: {
  isSearchRoute: boolean;
  currentSearch: string;
  isInputFocused: boolean;
}): { shouldSync: boolean; nextValue: string } {
  if (!options.isSearchRoute || options.isInputFocused) {
    return { shouldSync: false, nextValue: "" };
  }
  const { query } = parseGlobalSearchParams(options.currentSearch);
  return { shouldSync: true, nextValue: query };
}

export { formatAiTimestamp, tokenizeFtsSnippet };
