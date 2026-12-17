import {
  describeAiArtifactStatus,
  describeAiJobStatus,
  shouldPollAiJobs,
  type AiArtifactType,
} from "./aiArtifacts";
import { resolveWatchAiPollInterval } from "./watchIntelligence";

export type StudioConsentStatus = "no_transcript" | "consent_required" | "consented";

export interface StudioIntelligenceSummaryInput {
  isOwner: boolean;
  hasTranscript: boolean;
  consentActive?: boolean;
}

export interface StudioArtifactGenerationCheck {
  allowed: boolean;
  reason: string | null;
}

export interface StudioAiInvalidationTarget {
  invalidateTranscript: (input: { publicId: string }) => Promise<unknown>;
  invalidateVideoById: (input: { publicId: string }) => Promise<unknown>;
  invalidateVideoListMine: () => Promise<unknown>;
  invalidateIntelligence: (input: { publicId: string }) => Promise<unknown>;
  invalidateVideoTranscriptSearch: (input: { publicId: string }) => Promise<unknown>;
  invalidateMyTranscriptSearch: () => Promise<unknown>;
  invalidatePublicTranscriptSearch?: () => Promise<unknown>;
}

export interface StudioVideoLifecycleInvalidationTarget {
  invalidateVideoListMine: () => Promise<unknown>;
  invalidateVideoListFeed: () => Promise<unknown>;
  invalidateVideoById: (input: { publicId: string }) => Promise<unknown>;
  invalidateIntelligence: (input: { publicId: string }) => Promise<unknown>;
  invalidateTranscript?: (input: { publicId: string }) => Promise<unknown>;
  invalidateMyTranscriptSearch: () => Promise<unknown>;
  invalidatePublicTranscriptSearch: () => Promise<unknown>;
}

export type PendingVideoMutationCounts = Readonly<Record<string, number>>;

export interface StudioTranscriptSearchHitItem {
  videoPublicId: string;
  title: string;
  visibility: "public" | "unlisted" | "private";
  status: "ready" | "processing" | "blocked";
  channelHandle: string;
  channelName: string;
  language: string;
  transcriptVersion: number;
  snippet: string;
  matchedStartSeconds: number | null;
  matchedCueText: string | null;
}

export interface StudioTranscriptSearchState {
  offset: number;
  items: StudioTranscriptSearchHitItem[];
  appendError: string | null;
}

/**
 * Resolves creator consent state strictly from backend fields without inferring consent
 * when consentActive is absent or false.
 */
export function resolveStudioConsentState(
  input: StudioIntelligenceSummaryInput | null | undefined
): StudioConsentStatus {
  if (!input || !input.hasTranscript) {
    return "no_transcript";
  }
  if (input.isOwner && input.consentActive === true) {
    return "consented";
  }
  return "consent_required";
}

export function isCurrentStudioVideo(
  activeVideoId: string | null | undefined,
  requestVideoId: string | null | undefined
): boolean {
  return Boolean(activeVideoId) && Boolean(requestVideoId) && activeVideoId === requestVideoId;
}

/**
 * Checks whether a single artifact type can be queued for generation or regeneration.
 */
export function checkStudioArtifactGeneration(options: {
  videoStatus: string;
  hasTranscript: boolean;
  hasTimestamps: boolean;
  consentActive?: boolean;
  isOwner: boolean;
  aiConfigured: boolean;
  artifactType: AiArtifactType;
  jobs: ReadonlyArray<{ artifactType?: string; status?: string | null }>;
  isMutationPending?: boolean;
}): StudioArtifactGenerationCheck {
  if (options.isMutationPending) {
    return { allowed: false, reason: "A request is already in progress." };
  }
  if (!options.isOwner) {
    return { allowed: false, reason: "Only the video owner can generate AI artifacts." };
  }
  if (options.videoStatus === "blocked") {
    return { allowed: false, reason: "Blocked videos cannot be processed by AI." };
  }
  if (options.videoStatus !== "ready") {
    return { allowed: false, reason: "Video must finish processing before AI generation." };
  }
  if (!options.hasTranscript) {
    return { allowed: false, reason: "Upload or paste a transcript first." };
  }
  if (options.consentActive !== true) {
    return {
      allowed: false,
      reason: "Enable external AI processing consent before generating artifacts.",
    };
  }

  const requiresExternalProvider = !(
    options.artifactType === "chapters" && !options.hasTimestamps
  );
  if (requiresExternalProvider && !options.aiConfigured) {
    return {
      allowed: false,
      reason: "No external AI provider is configured on the server.",
    };
  }

  const hasActiveJob = options.jobs.some(
    (job) =>
      job.artifactType === options.artifactType &&
      (job.status === "queued" || job.status === "processing")
  );
  if (hasActiveJob) {
    return { allowed: false, reason: "A generation job is already active for this type." };
  }

  return { allowed: true, reason: null };
}

export function canRunStudioBatchGeneration(options: {
  videoStatus: string;
  hasTranscript: boolean;
  hasTimestamps: boolean;
  consentActive?: boolean;
  isOwner: boolean;
  aiConfigured: boolean;
  artifacts: ReadonlyArray<{ artifactType: AiArtifactType; isStale?: boolean }>;
  jobs: ReadonlyArray<{ artifactType?: string; status?: string | null }>;
  forceRegenerate: boolean;
  isMutationPending?: boolean;
}): { allowed: boolean; reason: string | null } {
  if (options.isMutationPending) {
    return { allowed: false, reason: "A batch generation request is already in progress." };
  }
  if (!options.isOwner) {
    return { allowed: false, reason: "Only the video owner can generate AI artifacts." };
  }
  if (options.videoStatus === "blocked") {
    return { allowed: false, reason: "Blocked videos cannot be processed by AI." };
  }
  if (options.videoStatus !== "ready") {
    return { allowed: false, reason: "Video must finish processing before AI generation." };
  }
  if (!options.hasTranscript) {
    return { allowed: false, reason: "Upload or paste a transcript first." };
  }
  if (options.consentActive !== true) {
    return {
      allowed: false,
      reason: "Enable external AI processing consent before generating artifacts.",
    };
  }

  const freshSet = new Set<AiArtifactType>();
  if (!options.forceRegenerate) {
    for (const art of options.artifacts) {
      if (!art.isStale) {
        freshSet.add(art.artifactType);
      }
    }
  }

  const activeSet = new Set<string>();
  for (const job of options.jobs) {
    if (job.artifactType && (job.status === "queued" || job.status === "processing")) {
      activeSet.add(job.artifactType);
    }
  }

  const candidateTypes = (["summary", "chapters", "learning_notes"] as const).filter(
    (type) => !freshSet.has(type) && !activeSet.has(type)
  );
  if (candidateTypes.length === 0) {
    return {
      allowed: false,
      reason:
        activeSet.size > 0
          ? "All remaining artifacts already have active queued or processing jobs."
          : "All AI artifacts are already up to date.",
    };
  }

  const needsExternalProvider = candidateTypes.some(
    (type) => !(type === "chapters" && !options.hasTimestamps)
  );
  if (needsExternalProvider && !options.aiConfigured) {
    return {
      allowed: false,
      reason: "No external AI provider is configured on the server.",
    };
  }

  return { allowed: true, reason: null };
}

export function resolveStudioAiPollInterval(options: {
  open: boolean;
  isOwner: boolean;
  jobs: ReadonlyArray<{ status?: string | null }> | null | undefined;
  isDocumentVisible: boolean;
}): number | false {
  return resolveWatchAiPollInterval({
    isOwner: options.isOwner,
    jobs: options.jobs,
    isPanelActive: options.open,
    isDocumentVisible: options.isDocumentVisible,
  });
}

export function incrementPendingVideoMutation(
  counts: PendingVideoMutationCounts,
  videoPublicId: string
): Record<string, number> {
  if (!videoPublicId) {
    return { ...counts };
  }
  const current = Math.max(0, counts[videoPublicId] ?? 0);
  return {
    ...counts,
    [videoPublicId]: current + 1,
  };
}

export function decrementPendingVideoMutation(
  counts: PendingVideoMutationCounts,
  videoPublicId: string
): Record<string, number> {
  if (!videoPublicId) {
    return { ...counts };
  }
  const current = Math.max(0, counts[videoPublicId] ?? 0);
  const next = Math.max(0, current - 1);
  const copy: Record<string, number> = { ...counts };
  if (next === 0) {
    delete copy[videoPublicId];
  } else {
    copy[videoPublicId] = next;
  }
  return copy;
}

export function isVideoMutationPending(
  counts: PendingVideoMutationCounts,
  videoPublicId: string | null | undefined
): boolean {
  if (!videoPublicId) return false;
  return (counts[videoPublicId] ?? 0) > 0;
}

/**
 * Invalidates all transcript, video, WatchPage intelligence, and Studio/public search caches
 * affected by transcript replacement, consent revocation, or artifact mutations.
 */
export async function invalidateStudioAiCaches(
  target: StudioAiInvalidationTarget,
  publicId: string
): Promise<void> {
  const tasks: Promise<unknown>[] = [
    target.invalidateVideoListMine(),
    target.invalidateMyTranscriptSearch(),
  ];
  if (target.invalidatePublicTranscriptSearch) {
    tasks.push(target.invalidatePublicTranscriptSearch());
  }
  if (publicId) {
    tasks.push(
      target.invalidateTranscript({ publicId }),
      target.invalidateVideoById({ publicId }),
      target.invalidateIntelligence({ publicId }),
      target.invalidateVideoTranscriptSearch({ publicId })
    );
  }
  await Promise.all(tasks);
}

/**
 * Invalidates video lists, video detail/AI caches, and creator/public transcript search
 * caches after video visibility, metadata, or deletion mutations in Creator Studio.
 */
export async function invalidateStudioVideoLifecycleCaches(
  target: StudioVideoLifecycleInvalidationTarget,
  publicId: string
): Promise<void> {
  const tasks: Promise<unknown>[] = [
    target.invalidateVideoListMine(),
    target.invalidateVideoListFeed(),
    target.invalidateMyTranscriptSearch(),
    target.invalidatePublicTranscriptSearch(),
  ];
  if (publicId) {
    tasks.push(
      target.invalidateVideoById({ publicId }),
      target.invalidateIntelligence({ publicId })
    );
    if (target.invalidateTranscript) {
      tasks.push(target.invalidateTranscript({ publicId }));
    }
  }
  await Promise.all(tasks);
}

export function createInitialStudioTranscriptSearchState(): StudioTranscriptSearchState {
  return {
    offset: 0,
    items: [],
    appendError: null,
  };
}

export function applyStudioTranscriptSearchError(
  prev: StudioTranscriptSearchState,
  errorMessage: string
): StudioTranscriptSearchState {
  if (prev.offset === 0 || prev.items.length === 0) {
    return prev;
  }
  return {
    ...prev,
    appendError: errorMessage,
  };
}

export function buildCreatorTranscriptWatchHref(
  videoPublicId: string,
  matchedStartSeconds: number | null
): string {
  if (
    typeof matchedStartSeconds === "number" &&
    Number.isFinite(matchedStartSeconds) &&
    matchedStartSeconds > 0
  ) {
    return `/watch/${videoPublicId}?t=${Math.floor(matchedStartSeconds)}`;
  }
  return `/watch/${videoPublicId}`;
}

export { describeAiArtifactStatus, describeAiJobStatus, shouldPollAiJobs };
