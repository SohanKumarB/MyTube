import { describe, expect, it } from "vitest";
import {
  MAX_GLOBAL_SEARCH_QUERY_LENGTH,
  applyGlobalTranscriptAppendRetryFailure,
  applyGlobalTranscriptAppendRetryStart,
  applyGlobalTranscriptSearchError,
  buildGlobalSearchUrl,
  buildGlobalTranscriptWatchHref,
  buildHeaderSearchTarget,
  buildScopeSwitchUrl,
  canStartTranscriptLoadMore,
  canStartTranscriptRetryAppend,
  createInitialGlobalTranscriptSearchState,
  createScopedGlobalTranscriptSearchState,
  formatGlobalTranscriptTimestampLabel,
  hasValidTranscriptTimestamp,
  isCurrentTranscriptRetryAttempt,
  isValidGlobalSearchQuery,
  parseGlobalSearchParams,
  parseGlobalTranscriptSnippet,
  reconcileGlobalTranscriptSearchPage,
  resolveHeaderSearchInputSync,
  resolveScopedGlobalTranscriptSearchState,
  type GlobalTranscriptSearchHit,
} from "./globalSearch";

function makeHit(
  videoPublicId: string,
  overrides: Partial<GlobalTranscriptSearchHit> = {}
): GlobalTranscriptSearchHit {
  return {
    videoPublicId,
    title: `Video ${videoPublicId}`,
    channelHandle: "creator",
    channelName: "Creator",
    language: "en",
    transcriptVersion: 1,
    snippet: "Sample [sqlite] transcript excerpt",
    matchedStartSeconds: 12,
    matchedCueText: "Sample [sqlite] cue text",
    ...overrides,
  };
}

describe("globalSearch helpers & regressions", () => {
  it("parses q and scope safely and falls back to videos for missing or invalid scope values", () => {
    expect(parseGlobalSearchParams("")).toEqual({
      query: "",
      trimmedQuery: "",
      scope: "videos",
    });
    expect(parseGlobalSearchParams("?q=%20sqlite%20wal%20")).toEqual({
      query: " sqlite wal ",
      trimmedQuery: "sqlite wal",
      scope: "videos",
    });
    expect(parseGlobalSearchParams("?q=indexes&scope=transcripts")).toEqual({
      query: "indexes",
      trimmedQuery: "indexes",
      scope: "transcripts",
    });
    expect(parseGlobalSearchParams("q=indexes&scope=TRANSCRIPTS")).toEqual({
      query: "indexes",
      trimmedQuery: "indexes",
      scope: "transcripts",
    });
    expect(parseGlobalSearchParams("?q=indexes&scope=channels")).toEqual({
      query: "indexes",
      trimmedQuery: "indexes",
      scope: "videos",
    });
    expect(parseGlobalSearchParams("?q=indexes&scope=")).toEqual({
      query: "indexes",
      trimmedQuery: "indexes",
      scope: "videos",
    });
  });

  it("builds search URLs preserving active scope and legacy video search URLs", () => {
    expect(buildGlobalSearchUrl({ query: "   ", scope: "videos" })).toBe("/search");
    expect(buildGlobalSearchUrl({ query: " sqlite fts ", scope: "videos" })).toBe(
      "/search?q=sqlite%20fts"
    );
    expect(buildGlobalSearchUrl({ query: " sqlite fts ", scope: "transcripts" })).toBe(
      "/search?q=sqlite%20fts&scope=transcripts"
    );
    expect(buildGlobalSearchUrl({ query: "   ", scope: "transcripts" })).toBe(
      "/search?scope=transcripts"
    );
  });

  it("treats matchedStartSeconds === 0 as valid when building WatchPage timestamp hrefs and labels", () => {
    expect(hasValidTranscriptTimestamp(0)).toBe(true);
    expect(hasValidTranscriptTimestamp(null)).toBe(false);
    expect(hasValidTranscriptTimestamp(undefined)).toBe(false);
    expect(hasValidTranscriptTimestamp(-1)).toBe(false);
    expect(hasValidTranscriptTimestamp(Number.NaN)).toBe(false);

    expect(buildGlobalTranscriptWatchHref("vid-zero", 0)).toBe("/watch/vid-zero?t=0");
    expect(formatGlobalTranscriptTimestampLabel(0)).toBe("0:00");

    expect(buildGlobalTranscriptWatchHref("vid-mid", 93.9)).toBe("/watch/vid-mid?t=93");
    expect(formatGlobalTranscriptTimestampLabel(93.9)).toBe("1:33");

    expect(buildGlobalTranscriptWatchHref("vid-plain", null)).toBe("/watch/vid-plain");
    expect(formatGlobalTranscriptTimestampLabel(null)).toBeNull();
  });

  it("preserves previously loaded results on append errors and reconciles retries without duplicates", () => {
    const initial = createInitialGlobalTranscriptSearchState();
    // Page 0 error must not produce an appendError banner
    const page0Err = applyGlobalTranscriptSearchError(initial, "Rate limited");
    expect(page0Err).toEqual(initial);

    const hit1 = makeHit("vid-1", { matchedStartSeconds: 0 });
    const hit2 = makeHit("vid-2", { matchedStartSeconds: 45 });
    const afterPage0 = reconcileGlobalTranscriptSearchPage(initial, [hit1, hit2], false);
    expect(afterPage0.items).toEqual([hit1, hit2]);
    expect(afterPage0.appendError).toBeNull();

    // Advance offset to request page 1
    const requestingPage1 = { ...afterPage0, offset: 2 };
    const afterAppendError = applyGlobalTranscriptSearchError(requestingPage1, "Too many requests");
    expect(afterAppendError.items).toEqual([hit1, hit2]);
    expect(afterAppendError.offset).toBe(2);
    expect(afterAppendError.appendError).toBe("Too many requests");

    // Retry succeeds with an overlapping hit (hit2) and a new hit (hit3)
    const hit3 = makeHit("vid-3", { matchedStartSeconds: null });
    const afterRetry = reconcileGlobalTranscriptSearchPage(
      afterAppendError,
      [hit2, hit3],
      true
    );
    expect(afterRetry.appendError).toBeNull();
    expect(afterRetry.items.map((item) => item.videoPublicId)).toEqual(["vid-1", "vid-2", "vid-3"]);

    // Non-append refetch at offset > 0 signals offset reset to 0 while keeping current items
    const nonAppendRefetch = reconcileGlobalTranscriptSearchPage(
      { ...afterRetry, offset: 2 },
      [hit1],
      false
    );
    expect(nonAppendRefetch.offset).toBe(0);
    expect(nonAppendRefetch.items.map((item) => item.videoPublicId)).toEqual([
      "vid-1",
      "vid-2",
      "vid-3",
    ]);
  });

  it("reuses FTS snippet tokenization without interpreting HTML", () => {
    expect(parseGlobalTranscriptSnippet("<script>[alert]</script> test")).toEqual([
      { text: "<script>", highlighted: false },
      { text: "alert", highlighted: true },
      { text: "</script> test", highlighted: false },
    ]);
  });

  it("preserves queries when switching tabs, resets query-scoped pagination, and rejects empty or oversized queries", () => {
    expect(isValidGlobalSearchQuery("")).toBe(false);
    expect(isValidGlobalSearchQuery("   ")).toBe(false);
    expect(isValidGlobalSearchQuery("a")).toBe(true);
    expect(isValidGlobalSearchQuery("x".repeat(MAX_GLOBAL_SEARCH_QUERY_LENGTH))).toBe(true);
    expect(isValidGlobalSearchQuery("x".repeat(MAX_GLOBAL_SEARCH_QUERY_LENGTH + 1))).toBe(false);

    // Malformed / encoded special characters do not crash param parsing
    expect(parseGlobalSearchParams("?q=%22sqlite%22%20OR%20!!!&scope=transcripts")).toEqual({
      query: '"sqlite" OR !!!',
      trimmedQuery: '"sqlite" OR !!!',
      scope: "transcripts",
    });

    // Tab switches preserve active query or draft query
    expect(
      buildScopeSwitchUrl({
        currentSearch: "?q=sqlite",
        nextScope: "transcripts",
        draftQuery: "sqlite",
      })
    ).toBe("/search?q=sqlite&scope=transcripts");
    expect(
      buildScopeSwitchUrl({
        currentSearch: "?q=sqlite&scope=transcripts",
        nextScope: "videos",
        draftQuery: "sqlite",
      })
    ).toBe("/search?q=sqlite");
    expect(
      buildScopeSwitchUrl({
        currentSearch: "?q=sqlite",
        nextScope: "transcripts",
        draftQuery: "  fts5  ",
      })
    ).toBe("/search?q=fts5&scope=transcripts");

    // Query change resets scoped pagination synchronously so new queries never use old offsets
    const prevScoped = {
      query: "alpha",
      state: {
        offset: 15,
        items: [makeHit("vid-alpha")],
        appendError: "old error",
      },
    };
    expect(resolveScopedGlobalTranscriptSearchState(prevScoped, "alpha")).toEqual(prevScoped.state);
    expect(resolveScopedGlobalTranscriptSearchState(prevScoped, "beta")).toEqual(
      createScopedGlobalTranscriptSearchState("beta").state
    );
  });

  it("synchronizes AppHeader search input with URL/Back/Forward while preserving transcript scope and active typing", () => {
    // Preserves scope=transcripts only when submitting while on transcript search route
    expect(
      buildHeaderSearchTarget({
        query: "indexes",
        isSearchRoute: true,
        currentSearch: "?q=sqlite&scope=transcripts",
      })
    ).toBe("/search?q=indexes&scope=transcripts");
    expect(
      buildHeaderSearchTarget({
        query: "",
        isSearchRoute: true,
        currentSearch: "?q=sqlite&scope=transcripts",
      })
    ).toBe("/search?scope=transcripts");
    expect(
      buildHeaderSearchTarget({
        query: "indexes",
        isSearchRoute: true,
        currentSearch: "?q=sqlite",
      })
    ).toBe("/search?q=indexes");
    expect(
      buildHeaderSearchTarget({
        query: "indexes",
        isSearchRoute: false,
        currentSearch: "?scope=transcripts",
      })
    ).toBe("/search?q=indexes");

    // Syncs on /search when not focused (e.g. browser Back/Forward or page form submit)
    expect(
      resolveHeaderSearchInputSync({
        isSearchRoute: true,
        currentSearch: "?q=back%20history&scope=transcripts",
        isInputFocused: false,
      })
    ).toEqual({ shouldSync: true, nextValue: "back history" });

    // Never overwrites input while user is actively typing
    expect(
      resolveHeaderSearchInputSync({
        isSearchRoute: true,
        currentSearch: "?q=old&scope=transcripts",
        isInputFocused: true,
      })
    ).toEqual({ shouldSync: false, nextValue: "" });

    // Does not clobber header input on non-search routes
    expect(
      resolveHeaderSearchInputSync({
        isSearchRoute: false,
        currentSearch: "?q=ignored",
        isInputFocused: false,
      })
    ).toEqual({ shouldSync: false, nextValue: "" });
  });

  it("handles repeated identical append retry errors, recovery, overlap guards, and stale query isolation", () => {
    const identicalMsg = "Too many search requests. Please wait a minute before searching again.";
    const hit1 = makeHit("vid-1", { matchedStartSeconds: 5 });
    const hit2 = makeHit("vid-2", { matchedStartSeconds: 20 });
    const hit3 = makeHit("vid-3", { matchedStartSeconds: 45 });

    let isAppending = false;
    let activeQuery = "sqlite";
    let retryToken = 0;

    // Initial page 0 loaded -> offset becomes 2 for Load More
    let scoped = {
      query: activeQuery,
      state: {
        ...reconcileGlobalTranscriptSearchPage(
          createInitialGlobalTranscriptSearchState(),
          [hit1, hit2],
          false
        ),
        offset: 2,
      },
    };

    // Guard blocks overlapping Load More while fetching or appending
    expect(
      canStartTranscriptLoadMore({
        hasMore: true,
        nextOffset: 2,
        isFetching: false,
        isAppending: false,
      })
    ).toBe(true);
    expect(
      canStartTranscriptLoadMore({
        hasMore: true,
        nextOffset: 2,
        isFetching: true,
        isAppending: false,
      })
    ).toBe(false);
    expect(
      canStartTranscriptLoadMore({
        hasMore: true,
        nextOffset: 2,
        isFetching: false,
        isAppending: true,
      })
    ).toBe(false);

    // First append failure
    scoped = applyGlobalTranscriptAppendRetryFailure(scoped, "sqlite", activeQuery, identicalMsg);
    expect(scoped.state.items).toEqual([hit1, hit2]);
    expect(scoped.state.appendError).toBe(identicalMsg);

    // Multiple repeated retries failing with the EXACT same error message
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(
        canStartTranscriptRetryAppend({
          offset: scoped.state.offset,
          isFetching: false,
          isAppending,
        })
      ).toBe(true);

      isAppending = true;
      const attemptToken = ++retryToken;
      scoped = applyGlobalTranscriptAppendRetryStart(scoped, activeQuery);
      expect(scoped.state.appendError).toBeNull();
      expect(scoped.state.items).toEqual([hit1, hit2]);

      // Overlapping retry attempt must be rejected while in-flight
      expect(
        canStartTranscriptRetryAppend({
          offset: scoped.state.offset,
          isFetching: false,
          isAppending,
        })
      ).toBe(false);

      // Identical failure arrives
      expect(
        isCurrentTranscriptRetryAttempt({
          requestQuery: "sqlite",
          activeQuery,
          retryToken: attemptToken,
          currentRetryToken: retryToken,
        })
      ).toBe(true);
      scoped = applyGlobalTranscriptAppendRetryFailure(scoped, "sqlite", activeQuery, identicalMsg);
      isAppending = false;

      expect(scoped.state.items).toEqual([hit1, hit2]);
      expect(scoped.state.offset).toBe(2);
      expect(scoped.state.appendError).toBe(identicalMsg);
    }

    // Subsequent retry succeeds cleanly and appends without duplicates
    isAppending = true;
    scoped = applyGlobalTranscriptAppendRetryStart(scoped, activeQuery);
    scoped = {
      query: activeQuery,
      state: reconcileGlobalTranscriptSearchPage(scoped.state, [hit2, hit3], true),
    };
    isAppending = false;
    expect(scoped.state.appendError).toBeNull();
    expect(scoped.state.items.map((h) => h.videoPublicId)).toEqual(["vid-1", "vid-2", "vid-3"]);

    // Query change during an in-flight retry isolates new query from stale retry settlement
    const staleToken = ++retryToken;
    const staleQuery = activeQuery;
    activeQuery = "postgres";
    ++retryToken;
    let newScoped = createScopedGlobalTranscriptSearchState(activeQuery);
    newScoped = {
      query: activeQuery,
      state: reconcileGlobalTranscriptSearchPage(newScoped.state, [hit3], false),
    };

    expect(
      isCurrentTranscriptRetryAttempt({
        requestQuery: staleQuery,
        activeQuery,
        retryToken: staleToken,
        currentRetryToken: retryToken,
      })
    ).toBe(false);
    const afterStaleFailure = applyGlobalTranscriptAppendRetryFailure(
      newScoped,
      staleQuery,
      activeQuery,
      identicalMsg
    );
    expect(afterStaleFailure).toEqual(newScoped);
    expect(afterStaleFailure.state.appendError).toBeNull();
  });
});
