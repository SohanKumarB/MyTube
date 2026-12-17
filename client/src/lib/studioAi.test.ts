import { describe, expect, it, vi } from "vitest";
import { reconcilePaginatedPage } from "./pagination";
import {
  applyStudioTranscriptSearchError,
  buildCreatorTranscriptWatchHref,
  canRunStudioBatchGeneration,
  checkStudioArtifactGeneration,
  createInitialStudioTranscriptSearchState,
  decrementPendingVideoMutation,
  incrementPendingVideoMutation,
  invalidateStudioAiCaches,
  invalidateStudioVideoLifecycleCaches,
  isCurrentStudioVideo,
  isVideoMutationPending,
  resolveStudioAiPollInterval,
  resolveStudioConsentState,
  type PendingVideoMutationCounts,
  type StudioTranscriptSearchHitItem,
} from "./studioAi";

describe("studioAi helpers & regressions", () => {
  it("never infers consent from missing data and enforces explicit consentActive === true", () => {
    expect(resolveStudioConsentState(null)).toBe("no_transcript");
    expect(resolveStudioConsentState({ isOwner: true, hasTranscript: false })).toBe(
      "no_transcript"
    );
    // Missing consentActive must NOT be treated as consented
    expect(resolveStudioConsentState({ isOwner: true, hasTranscript: true })).toBe(
      "consent_required"
    );
    expect(
      resolveStudioConsentState({ isOwner: true, hasTranscript: true, consentActive: false })
    ).toBe("consent_required");
    // Non-owner can never be consented
    expect(
      resolveStudioConsentState({ isOwner: false, hasTranscript: true, consentActive: true })
    ).toBe("consent_required");
    expect(
      resolveStudioConsentState({ isOwner: true, hasTranscript: true, consentActive: true })
    ).toBe("consented");
  });

  it("gates single and batch AI generation by ownership, status, transcript, consent, provider config, and active jobs", () => {
    const base = {
      videoStatus: "ready",
      hasTranscript: true,
      hasTimestamps: true,
      consentActive: true,
      isOwner: true,
      aiConfigured: true,
      jobs: [] as Array<{ artifactType?: string; status?: string }>,
    };

    expect(checkStudioArtifactGeneration({ ...base, artifactType: "summary" })).toEqual({
      allowed: true,
      reason: null,
    });
    expect(
      checkStudioArtifactGeneration({ ...base, consentActive: false, artifactType: "summary" }).allowed
    ).toBe(false);
    expect(
      checkStudioArtifactGeneration({ ...base, videoStatus: "blocked", artifactType: "summary" })
        .allowed
    ).toBe(false);
    expect(
      checkStudioArtifactGeneration({ ...base, videoStatus: "processing", artifactType: "summary" })
        .allowed
    ).toBe(false);
    expect(
      checkStudioArtifactGeneration({
        ...base,
        aiConfigured: false,
        artifactType: "summary",
      }).allowed
    ).toBe(false);
    // Plain-text chapters skip external provider and produce deterministic skipped payload
    expect(
      checkStudioArtifactGeneration({
        ...base,
        hasTimestamps: false,
        aiConfigured: false,
        artifactType: "chapters",
      }).allowed
    ).toBe(true);
    // Active job blocks duplicate generation for same type, allows other types
    expect(
      checkStudioArtifactGeneration({
        ...base,
        jobs: [{ artifactType: "summary", status: "processing" }],
        artifactType: "summary",
      }).allowed
    ).toBe(false);
    expect(
      checkStudioArtifactGeneration({
        ...base,
        jobs: [{ artifactType: "summary", status: "processing" }],
        artifactType: "chapters",
      }).allowed
    ).toBe(true);

    // Batch generation: skips when all fresh and forceRegenerate is false, allows when forceRegenerate is true
    const allFresh = [
      { artifactType: "summary" as const, isStale: false },
      { artifactType: "chapters" as const, isStale: false },
      { artifactType: "learning_notes" as const, isStale: false },
    ];
    expect(
      canRunStudioBatchGeneration({
        ...base,
        artifacts: allFresh,
        forceRegenerate: false,
      }).allowed
    ).toBe(false);
    expect(
      canRunStudioBatchGeneration({
        ...base,
        artifacts: allFresh,
        forceRegenerate: true,
      }).allowed
    ).toBe(true);
    // Stale artifact makes batch generation eligible even with forceRegenerate: false
    expect(
      canRunStudioBatchGeneration({
        ...base,
        artifacts: [
          { artifactType: "summary", isStale: true },
          { artifactType: "chapters", isStale: false },
          { artifactType: "learning_notes", isStale: false },
        ],
        forceRegenerate: false,
      }).allowed
    ).toBe(true);
  });

  it("polls only while Studio AI dialog is open, owner-verified, visible, and has active jobs", () => {
    const active = [{ status: "queued" }];
    const terminal = [{ status: "completed" }, { status: "cancelled" }];

    expect(
      resolveStudioAiPollInterval({
        open: false,
        isOwner: true,
        jobs: active,
        isDocumentVisible: true,
      })
    ).toBe(false);
    expect(
      resolveStudioAiPollInterval({
        open: true,
        isOwner: true,
        jobs: terminal,
        isDocumentVisible: true,
      })
    ).toBe(false);
    expect(
      resolveStudioAiPollInterval({
        open: true,
        isOwner: true,
        jobs: active,
        isDocumentVisible: false,
      })
    ).toBe(false);
    expect(
      resolveStudioAiPollInterval({
        open: true,
        isOwner: true,
        jobs: active,
        isDocumentVisible: true,
      })
    ).toBe(2_500);
  });

  it("invalidates all affected transcript, video, WatchPage intelligence, and Studio/public search caches", async () => {
    const target = {
      invalidateTranscript: vi.fn().mockResolvedValue(undefined),
      invalidateVideoById: vi.fn().mockResolvedValue(undefined),
      invalidateVideoListMine: vi.fn().mockResolvedValue(undefined),
      invalidateIntelligence: vi.fn().mockResolvedValue(undefined),
      invalidateVideoTranscriptSearch: vi.fn().mockResolvedValue(undefined),
      invalidateMyTranscriptSearch: vi.fn().mockResolvedValue(undefined),
      invalidatePublicTranscriptSearch: vi.fn().mockResolvedValue(undefined),
    };

    await invalidateStudioAiCaches(target, "vid-studio-1");

    expect(target.invalidateTranscript).toHaveBeenCalledWith({ publicId: "vid-studio-1" });
    expect(target.invalidateVideoById).toHaveBeenCalledWith({ publicId: "vid-studio-1" });
    expect(target.invalidateVideoListMine).toHaveBeenCalledTimes(1);
    expect(target.invalidateIntelligence).toHaveBeenCalledWith({ publicId: "vid-studio-1" });
    expect(target.invalidateVideoTranscriptSearch).toHaveBeenCalledWith({
      publicId: "vid-studio-1",
    });
    expect(target.invalidateMyTranscriptSearch).toHaveBeenCalledTimes(1);
    expect(target.invalidatePublicTranscriptSearch).toHaveBeenCalledTimes(1);

    const lifecycleTarget = {
      invalidateVideoListMine: vi.fn().mockResolvedValue(undefined),
      invalidateVideoListFeed: vi.fn().mockResolvedValue(undefined),
      invalidateVideoById: vi.fn().mockResolvedValue(undefined),
      invalidateIntelligence: vi.fn().mockResolvedValue(undefined),
      invalidateTranscript: vi.fn().mockResolvedValue(undefined),
      invalidateMyTranscriptSearch: vi.fn().mockResolvedValue(undefined),
      invalidatePublicTranscriptSearch: vi.fn().mockResolvedValue(undefined),
    };
    await invalidateStudioVideoLifecycleCaches(lifecycleTarget, "vid-studio-1");
    expect(lifecycleTarget.invalidateVideoListMine).toHaveBeenCalledTimes(1);
    expect(lifecycleTarget.invalidateVideoListFeed).toHaveBeenCalledTimes(1);
    expect(lifecycleTarget.invalidateVideoById).toHaveBeenCalledWith({ publicId: "vid-studio-1" });
    expect(lifecycleTarget.invalidateIntelligence).toHaveBeenCalledWith({
      publicId: "vid-studio-1",
    });
    expect(lifecycleTarget.invalidateTranscript).toHaveBeenCalledWith({
      publicId: "vid-studio-1",
    });
    expect(lifecycleTarget.invalidateMyTranscriptSearch).toHaveBeenCalledTimes(1);
    expect(lifecycleTarget.invalidatePublicTranscriptSearch).toHaveBeenCalledTimes(1);

    expect(isCurrentStudioVideo("vid-studio-1", "vid-studio-1")).toBe(true);
    expect(isCurrentStudioVideo("vid-studio-2", "vid-studio-1")).toBe(false);
  });

  it("tracks per-video pending mutations safely across overlapping operations and rapid A -> B -> A switches", () => {
    let counts: PendingVideoMutationCounts = {};
    expect(isVideoMutationPending(counts, "vid-A")).toBe(false);

    // Start op 1 on A, then switch to B: B must remain unlocked
    counts = incrementPendingVideoMutation(counts, "vid-A");
    expect(isVideoMutationPending(counts, "vid-A")).toBe(true);
    expect(isVideoMutationPending(counts, "vid-B")).toBe(false);

    // Overlapping op 2 on A and concurrent op on B
    counts = incrementPendingVideoMutation(counts, "vid-A");
    counts = incrementPendingVideoMutation(counts, "vid-B");
    expect(counts).toEqual({ "vid-A": 2, "vid-B": 1 });

    // Rapid switch back to A: A is still pending even after one finishes
    counts = decrementPendingVideoMutation(counts, "vid-A");
    expect(isVideoMutationPending(counts, "vid-A")).toBe(true);
    expect(isVideoMutationPending(counts, "vid-B")).toBe(true);

    // Second A op finishes; A unlocks cleanly while B stays locked
    counts = decrementPendingVideoMutation(counts, "vid-A");
    expect(isVideoMutationPending(counts, "vid-A")).toBe(false);
    expect(isVideoMutationPending(counts, "vid-B")).toBe(true);

    // Extra decrement must never go negative
    counts = decrementPendingVideoMutation(counts, "vid-A");
    counts = decrementPendingVideoMutation(counts, "vid-B");
    counts = decrementPendingVideoMutation(counts, "vid-B");
    expect(counts).toEqual({});
    expect(isVideoMutationPending(counts, "vid-A")).toBe(false);
    expect(isVideoMutationPending(counts, "vid-B")).toBe(false);
  });

  it("builds playback links and handles creator transcript search pagination errors and retry without duplicates", () => {
    expect(buildCreatorTranscriptWatchHref("vid-1", null)).toBe("/watch/vid-1");
    expect(buildCreatorTranscriptWatchHref("vid-1", 0)).toBe("/watch/vid-1");
    expect(buildCreatorTranscriptWatchHref("vid-1", 75.8)).toBe("/watch/vid-1?t=75");

    const hitKey = (hit: StudioTranscriptSearchHitItem) =>
      `${hit.videoPublicId}:${hit.transcriptVersion}:${hit.matchedStartSeconds ?? "none"}`;

    const initial = createInitialStudioTranscriptSearchState();
    const firstErr = applyStudioTranscriptSearchError(initial, "Rate limited");
    expect(firstErr.appendError).toBeNull();

    const page0: StudioTranscriptSearchHitItem[] = [
      {
        videoPublicId: "v1",
        title: "SQLite WAL",
        visibility: "public",
        status: "ready",
        channelHandle: "dev",
        channelName: "Dev Channel",
        language: "en",
        transcriptVersion: 2,
        snippet: "Understanding [checkpoint] timing",
        matchedStartSeconds: 42,
        matchedCueText: "Understanding [checkpoint] timing cleanly.",
      },
    ];
    const afterPage0 = {
      offset: 1,
      items: reconcilePaginatedPage([], page0, 0, false, hitKey).items,
      appendError: null,
    };

    const page1Err = applyStudioTranscriptSearchError(afterPage0, "429 wait");
    expect(page1Err.items).toEqual(page0);
    expect(page1Err.appendError).toBe("429 wait");

    const retryPage1: StudioTranscriptSearchHitItem[] = [
      ...page0,
      {
        videoPublicId: "v2",
        title: "Private Draft",
        visibility: "private",
        status: "ready",
        channelHandle: "dev",
        channelName: "Dev Channel",
        language: "en",
        transcriptVersion: 1,
        snippet: "Private [checkpoint] internals",
        matchedStartSeconds: null,
        matchedCueText: null,
      },
    ];
    const retried = reconcilePaginatedPage(
      page1Err.items,
      retryPage1,
      page1Err.offset,
      true,
      hitKey
    );
    expect(retried.shouldResetToFirstPage).toBe(false);
    expect(retried.items.map((r) => r.videoPublicId)).toEqual(["v1", "v2"]);
  });
});
