import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AiChaptersCard } from "../components/ai/AiChaptersCard";
import { AiLearningNotesTab } from "../components/ai/AiLearningNotesTab";
import { AiSummaryTab } from "../components/ai/AiSummaryTab";

(globalThis as typeof globalThis & { React?: typeof React }).React = React;
import { reconcilePaginatedPage } from "./pagination";
import {
  WATCH_AI_POLL_INTERVAL_MS,
  applyAskAiError,
  applyAskAiSuccess,
  applyTranscriptSearchError,
  createInitialTranscriptSearchState,
  findActiveChapterIndex,
  invalidateWatchAiCaches,
  isCurrentAskAiVideo,
  isValidAskAiQuestion,
  pickDefaultIntelligenceTab,
  resolveWatchAiPollInterval,
  seekWatchVideoElement,
  switchAskAiVideo,
} from "./watchIntelligence";
import { WatchHistorySyncController } from "./watchHistorySync";
import { WatchPlayerController } from "./watchPlayerController";

describe("watchIntelligence & WatchPage AI components", () => {
  it("seeks the shared video element safely and preserves WatchPlayerController state", () => {
    const historySync = new WatchHistorySyncController({
      throttleMs: 12_000,
      onSync: vi.fn().mockResolvedValue(undefined),
    });
    const controller = new WatchPlayerController({ historySync });
    controller.setVideo("vid-1");

    const videoEl = {
      currentTime: 5,
      duration: 120,
      readyState: 4,
      paused: false,
      playbackRate: 1,
      defaultPlaybackRate: 1,
      play: vi.fn().mockResolvedValue(undefined),
    };

    const onAfterSeek = vi.fn();
    expect(seekWatchVideoElement(null, 30, onAfterSeek)).toEqual({
      sought: false,
      clampedSeconds: null,
    });
    expect(seekWatchVideoElement(videoEl, Number.NaN, onAfterSeek)).toEqual({
      sought: false,
      clampedSeconds: null,
    });
    expect(onAfterSeek).not.toHaveBeenCalled();

    // Clamps above duration and below zero safely
    expect(seekWatchVideoElement(videoEl, 250, onAfterSeek)).toEqual({
      sought: true,
      clampedSeconds: 120,
    });
    expect(videoEl.currentTime).toBe(120);
    expect(onAfterSeek).toHaveBeenCalledTimes(1);

    expect(seekWatchVideoElement(videoEl, -15, onAfterSeek)).toEqual({
      sought: true,
      clampedSeconds: 0,
    });
    expect(videoEl.currentTime).toBe(0);

    // Works when duration is not loaded yet (0)
    const unloadedEl = { currentTime: 0, duration: 0 };
    expect(seekWatchVideoElement(unloadedEl, 42)).toEqual({
      sought: true,
      clampedSeconds: 42,
    });
    expect(unloadedEl.currentTime).toBe(42);

    // Seek does not fabricate playback progress inside WatchPlayerController
    expect(controller.hasPlaybackProgressed()).toBe(false);
    historySync.dispose();
  });

  it("polls only for owners when panel + tab are visible and jobs are active", () => {
    const activeJobs = [{ status: "queued" }, { status: "completed" }];
    const terminalJobs = [{ status: "completed" }, { status: "failed" }, { status: "cancelled" }];

    expect(
      resolveWatchAiPollInterval({
        isOwner: false,
        jobs: activeJobs,
        isPanelActive: true,
        isDocumentVisible: true,
      })
    ).toBe(false);

    expect(
      resolveWatchAiPollInterval({
        isOwner: true,
        jobs: activeJobs,
        isPanelActive: false,
        isDocumentVisible: true,
      })
    ).toBe(false);

    expect(
      resolveWatchAiPollInterval({
        isOwner: true,
        jobs: activeJobs,
        isPanelActive: true,
        isDocumentVisible: false,
      })
    ).toBe(false);

    expect(
      resolveWatchAiPollInterval({
        isOwner: true,
        jobs: terminalJobs,
        isPanelActive: true,
        isDocumentVisible: true,
      })
    ).toBe(false);

    expect(
      resolveWatchAiPollInterval({
        isOwner: true,
        jobs: activeJobs,
        isPanelActive: true,
        isDocumentVisible: true,
      })
    ).toBe(WATCH_AI_POLL_INTERVAL_MS);
  });

  it("resolves active chapters, default tabs, question lengths, and invalidates WatchPage AI caches", async () => {
    const chapters = [
      { startSeconds: 0, title: "Intro" },
      { startSeconds: 45, title: "Indexing" },
      { startSeconds: 110, title: "Benchmarks" },
    ];
    expect(findActiveChapterIndex(chapters, -1)).toBe(-1);
    expect(findActiveChapterIndex(chapters, 12)).toBe(0);
    expect(findActiveChapterIndex(chapters, 45)).toBe(1);
    expect(findActiveChapterIndex(chapters, 200)).toBe(2);

    expect(
      pickDefaultIntelligenceTab({
        availableArtifactTypes: ["chapters", "learning_notes"],
        hasTranscript: true,
        isAuthenticated: true,
      })
    ).toBe("chapters");
    expect(
      pickDefaultIntelligenceTab({
        availableArtifactTypes: [],
        hasTranscript: true,
        isAuthenticated: true,
      })
    ).toBe("ask");

    expect(isValidAskAiQuestion(" ")).toBe(false);
    expect(isValidAskAiQuestion("a")).toBe(false);
    expect(isValidAskAiQuestion("ok")).toBe(true);
    expect(isValidAskAiQuestion("x".repeat(501))).toBe(false);

    const invalidateTranscript = vi.fn().mockResolvedValue(undefined);
    const invalidateIntelligence = vi.fn().mockResolvedValue(undefined);
    const invalidateVideoTranscriptSearch = vi.fn().mockResolvedValue(undefined);
    await invalidateWatchAiCaches(
      { invalidateTranscript, invalidateIntelligence, invalidateVideoTranscriptSearch },
      "vid-abc"
    );
    expect(invalidateTranscript).toHaveBeenCalledWith({ publicId: "vid-abc" });
    expect(invalidateIntelligence).toHaveBeenCalledWith({ publicId: "vid-abc" });
    expect(invalidateVideoTranscriptSearch).toHaveBeenCalledWith({ publicId: "vid-abc" });
  });

  it("renders summary, chapters, and learning notes safely for malformed, stale, insufficient, and HTML-like payloads", () => {
    const malformedSummary = renderToStaticMarkup(
      React.createElement(AiSummaryTab, {
        artifact: {
          status: "ready",
          provider: "openai",
          model: "gpt-4o-mini",
          transcriptVersion: 1,
          payload: { broken: true },
        },
        hasTranscript: true,
        isOwner: false,
      })
    );
    expect(malformedSummary).toContain("Invalid summary format");

    const viewerStaleHiddenSummary = renderToStaticMarkup(
      React.createElement(AiSummaryTab, {
        artifact: {
          status: "ready",
          provider: "openai",
          model: "gpt-4o-mini",
          transcriptVersion: 2,
          isStale: true,
          payload: {
            insufficientContext: false,
            overview: "<script>alert(1)</script> safe text overview",
            keyTakeaways: ["Point A"],
            keyConcepts: ["WAL"],
          },
        },
        hasTranscript: true,
        isOwner: false,
      })
    );
    expect(viewerStaleHiddenSummary).not.toContain("<script>");
    expect(viewerStaleHiddenSummary).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(viewerStaleHiddenSummary).not.toContain("Outdated summary");

    const ownerStaleSummary = renderToStaticMarkup(
      React.createElement(AiSummaryTab, {
        artifact: {
          status: "ready",
          provider: "openai",
          model: "gpt-4o-mini",
          transcriptVersion: 2,
          isStale: true,
          payload: {
            insufficientContext: false,
            overview: "Owner overview",
            keyTakeaways: [],
            keyConcepts: [],
          },
        },
        hasTranscript: true,
        isOwner: true,
      })
    );
    expect(ownerStaleSummary).toContain("Outdated summary");

    const skippedChapters = renderToStaticMarkup(
      React.createElement(AiChaptersCard, {
        embedded: true,
        artifact: {
          status: "skipped_no_timestamps",
          provider: null,
          model: null,
          transcriptVersion: 1,
          payload: {
            skippedNoTimestamps: true,
            skipReason: "Plain-text transcript has no cues.",
            chapters: [],
          },
        },
        hasTranscript: true,
        hasTimestamps: false,
        isOwner: false,
      })
    );
    expect(skippedChapters).toContain("Chapters unavailable without timestamps");
    expect(skippedChapters).toContain("Plain-text transcript has no cues.");

    const malformedNotes = renderToStaticMarkup(
      React.createElement(AiLearningNotesTab, {
        artifact: {
          status: "ready",
          provider: "openai",
          model: "gpt-4o-mini",
          transcriptVersion: 1,
          payload: "not-an-object",
        },
        hasTranscript: true,
        isOwner: false,
      })
    );
    expect(malformedNotes).toContain("Invalid learning notes format");

    const activeChaptersHtml = renderToStaticMarkup(
      React.createElement(AiChaptersCard, {
        artifact: {
          status: "ready",
          provider: "openai",
          model: "gpt-4o-mini",
          transcriptVersion: 1,
          payload: {
            skippedNoTimestamps: false,
            chapters: [
              { startSeconds: 0, title: "Intro" },
              { startSeconds: 75, title: "WAL Checkpoints" },
            ],
          },
        },
        hasTranscript: true,
        hasTimestamps: true,
        isOwner: false,
        currentSeconds: 80,
      })
    );
    expect(activeChaptersHtml).toContain("1:15");
    expect(activeChaptersHtml).toContain('aria-current="true"');
  });

  it("prevents stale Video A Ask AI responses or errors from bleeding into Video B", () => {
    // User starts on Video A with an answer and error, then switches to Video B
    let state = applyAskAiSuccess(switchAskAiVideo("vid-A"), "vid-A", {
      question: "What is A?",
      answer: "Answer A",
      insufficientContext: false,
      citations: [{ startSeconds: 12, quote: "Video A citation quote here" }],
      provider: "openai",
      model: "gpt-4o-mini",
      transcriptVersion: 1,
    });
    expect(state.result?.answer).toBe("Answer A");

    // 4. Switching videos clears previous question, result, and error
    state = switchAskAiVideo("vid-B");
    expect(state).toEqual({
      activeVideoId: "vid-B",
      question: "",
      result: null,
      errorMsg: null,
    });

    // 1. In-flight Video A request completes while Video B is active -> ignored
    expect(isCurrentAskAiVideo(state.activeVideoId, "vid-A")).toBe(false);
    const afterStaleSuccess = applyAskAiSuccess(state, "vid-A", {
      question: "Stale Q on A",
      answer: "Stale Answer from A",
      insufficientContext: false,
      citations: [{ startSeconds: 99, quote: "Stale citation from A" }],
      provider: "openai",
      model: "gpt-4o-mini",
      transcriptVersion: 1,
    });
    expect(afterStaleSuccess).toEqual(state);
    expect(afterStaleSuccess.result).toBeNull();

    // 2. In-flight Video A request fails while Video B is active -> ignored
    const afterStaleError = applyAskAiError(afterStaleSuccess, "vid-A", "Video A failed");
    expect(afterStaleError).toEqual(state);
    expect(afterStaleError.errorMsg).toBeNull();

    // 3. Video B request completes normally -> applied cleanly
    const afterValidB = applyAskAiSuccess(afterStaleError, "vid-B", {
      question: "What is B?",
      answer: "Answer B",
      insufficientContext: false,
      citations: [{ startSeconds: 25, quote: "Grounded Video B quote" }],
      provider: "openai",
      model: "gpt-4o-mini",
      transcriptVersion: 2,
    });
    expect(afterValidB.result?.answer).toBe("Answer B");
    expect(afterValidB.result?.citations).toEqual([
      { startSeconds: 25, quote: "Grounded Video B quote" },
    ]);
  });

  it("handles transcript search first-page errors, later-page errors, retry, and deduplication", () => {
    const hitKey = (hit: { cueIndex: number | null; startMs: number | null; snippet: string }) =>
      `${hit.cueIndex ?? "plain"}:${hit.startMs ?? "none"}:${hit.snippet}`;

    // 1. First-page failure keeps items empty and does not set appendError
    const initial = createInitialTranscriptSearchState();
    const afterFirstPageErr = applyTranscriptSearchError(initial, "Network error");
    expect(afterFirstPageErr.items).toEqual([]);
    expect(afterFirstPageErr.appendError).toBeNull();

    // Page 0 succeeds with 2 hits
    const page0Items = [
      { cueIndex: 0, startMs: 0, endMs: 4000, snippet: "First [SQLite] cue" },
      { cueIndex: 1, startMs: 5000, endMs: 9000, snippet: "Second [WAL] cue" },
    ];
    const afterPage0 = {
      offset: 2,
      items: reconcilePaginatedPage([], page0Items, 0, false, hitKey).items,
      appendError: null,
    };

    // 2. Later-page failure after page 0 preserves page-0 results and sets inline appendError
    const afterPage1Err = applyTranscriptSearchError(
      afterPage0,
      "Too many transcript search requests. Please wait a minute."
    );
    expect(afterPage1Err.items).toEqual(page0Items);
    expect(afterPage1Err.offset).toBe(2);
    expect(afterPage1Err.appendError).toContain("Too many transcript search requests");

    // 3 & 4. Retry after failed later page succeeds without duplicating overlapping results
    const retryIncoming = [
      { cueIndex: 1, startMs: 5000, endMs: 9000, snippet: "Second [WAL] cue" },
      { cueIndex: 2, startMs: 10000, endMs: 14000, snippet: "Third [checkpoint] cue" },
    ];
    const retried = reconcilePaginatedPage(
      afterPage1Err.items,
      retryIncoming,
      afterPage1Err.offset,
      true,
      hitKey
    );
    expect(retried.shouldResetToFirstPage).toBe(false);
    expect(retried.items).toHaveLength(3);
    expect(retried.items.map((h) => h.cueIndex)).toEqual([0, 1, 2]);
  });
});
