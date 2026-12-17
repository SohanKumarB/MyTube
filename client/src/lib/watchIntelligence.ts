import {
  shouldPollAiJobs,
  type AiArtifactType,
  type ChapterItem,
} from "./aiArtifacts";

export interface WatchSeekableElement {
  currentTime: number;
  duration: number;
}

export type WatchIntelligenceTab = "summary" | "chapters" | "notes" | "ask";

export const WATCH_AI_POLL_INTERVAL_MS = 2_500;

/**
 * Clamps and applies a chapter, citation, or transcript seek onto the active video element
 * without interfering with WatchPlayerController's initial resume state.
 */
export function seekWatchVideoElement(
  videoEl: WatchSeekableElement | null,
  rawSeconds: number,
  onAfterSeek?: (clampedSeconds: number) => void
): { sought: boolean; clampedSeconds: number | null } {
  if (!videoEl || typeof rawSeconds !== "number" || !Number.isFinite(rawSeconds)) {
    return { sought: false, clampedSeconds: null };
  }

  const normalized = Math.max(0, rawSeconds);
  const maxSeconds =
    Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : normalized;
  const clampedSeconds = Math.max(0, Math.min(normalized, maxSeconds));

  videoEl.currentTime = clampedSeconds;
  onAfterSeek?.(clampedSeconds);
  return { sought: true, clampedSeconds };
}

/**
 * Computes active React Query polling interval strictly for owners while at least one job
 * is queued or processing and both the panel and browser tab are visible.
 */
export function resolveWatchAiPollInterval(options: {
  isOwner: boolean;
  jobs: ReadonlyArray<{ status?: string | null }> | null | undefined;
  isPanelActive: boolean;
  isDocumentVisible: boolean;
}): number | false {
  if (!options.isOwner || !options.isPanelActive || !options.isDocumentVisible) {
    return false;
  }
  return shouldPollAiJobs(options.jobs) ? WATCH_AI_POLL_INTERVAL_MS : false;
}

/**
 * Picks the active chapter index for a playback position (largest startSeconds <= currentSeconds).
 */
export function findActiveChapterIndex(
  chapters: readonly ChapterItem[],
  currentSeconds: number
): number {
  if (!Array.isArray(chapters) || chapters.length === 0 || !Number.isFinite(currentSeconds)) {
    return -1;
  }

  let activeIdx = -1;
  for (let i = 0; i < chapters.length; i += 1) {
    if (chapters[i]!.startSeconds <= currentSeconds) {
      activeIdx = i;
    }
  }
  return activeIdx;
}

export const MAX_ASK_AI_HISTORY_TURNS = 4;
export const MAX_ASK_AI_HISTORY_QUESTION_CHARS = 300;
export const MAX_ASK_AI_HISTORY_ANSWER_CHARS = 800;

export type AskAiEvidenceState = "supported" | "insufficient" | "conflicting";

export function pickDefaultIntelligenceTab(options: {
  availableArtifactTypes: ReadonlyArray<AiArtifactType>;
  hasTranscript: boolean;
  isAuthenticated: boolean;
  askAiEnabled?: boolean;
}): WatchIntelligenceTab {
  if (options.availableArtifactTypes.includes("summary")) return "summary";
  if (options.availableArtifactTypes.includes("chapters")) return "chapters";
  if (options.availableArtifactTypes.includes("learning_notes")) return "notes";
  if (options.hasTranscript && options.isAuthenticated && options.askAiEnabled !== false) {
    return "ask";
  }
  return "summary";
}

export function isValidAskAiQuestion(rawQuestion: string): boolean {
  const len = rawQuestion.trim().length;
  return len >= 2 && len <= 500;
}

export interface WatchAiInvalidationTarget {
  invalidateTranscript: (input: { publicId: string }) => Promise<unknown>;
  invalidateIntelligence: (input: { publicId: string }) => Promise<unknown>;
  invalidateVideoTranscriptSearch: (input: { publicId: string }) => Promise<unknown>;
}

/**
 * Invalidates WatchPage transcript & AI intelligence caches after version/consent conflicts
 * or creator updates.
 */
export async function invalidateWatchAiCaches(
  target: WatchAiInvalidationTarget,
  publicId: string
): Promise<void> {
  if (!publicId) return;
  await Promise.all([
    target.invalidateTranscript({ publicId }),
    target.invalidateIntelligence({ publicId }),
    target.invalidateVideoTranscriptSearch({ publicId }),
  ]);
}

export interface AskAiUiResult {
  question: string;
  answer: string;
  evidenceState: AskAiEvidenceState;
  insufficientContext: boolean;
  citations: Array<{ startSeconds: number | null; quote: string }>;
  provider: string;
  model: string;
  transcriptVersion: number;
  cached?: boolean;
}

export type AskAiUiResultInput = Omit<AskAiUiResult, "evidenceState"> & {
  evidenceState?: AskAiEvidenceState;
};

export interface AskAiPanelState {
  activeVideoId: string;
  question: string;
  turns: AskAiUiResult[];
  result: AskAiUiResult | null;
  transcriptVersion: number | null;
  staleClearedNotice: boolean;
  errorMsg: string | null;
}

export function isCurrentAskAiVideo(
  activeVideoId: string | null | undefined,
  requestVideoId: string | null | undefined
): boolean {
  return Boolean(activeVideoId) && Boolean(requestVideoId) && activeVideoId === requestVideoId;
}

export function switchAskAiVideo(
  nextVideoId: string,
  transcriptVersion: number | null = null
): AskAiPanelState {
  return {
    activeVideoId: nextVideoId,
    question: "",
    turns: [],
    result: null,
    transcriptVersion,
    staleClearedNotice: false,
    errorMsg: null,
  };
}

export function syncAskAiTranscriptVersion(
  state: AskAiPanelState,
  nextTranscriptVersion: number | null
): AskAiPanelState {
  if (nextTranscriptVersion === null) {
    return state;
  }
  if (state.transcriptVersion === null) {
    return {
      ...state,
      transcriptVersion: nextTranscriptVersion,
    };
  }
  if (state.transcriptVersion === nextTranscriptVersion) {
    return state;
  }
  return {
    ...state,
    turns: [],
    result: null,
    transcriptVersion: nextTranscriptVersion,
    staleClearedNotice: state.turns.length > 0,
    errorMsg: null,
  };
}

export function clearAskAiConversation(state: AskAiPanelState): AskAiPanelState {
  return {
    ...state,
    turns: [],
    result: null,
    staleClearedNotice: false,
    errorMsg: null,
  };
}

export function buildAskAiRequestHistory(
  turns: readonly AskAiUiResult[]
): Array<{ question: string; answer: string }> {
  if (!Array.isArray(turns) || turns.length === 0) {
    return [];
  }
  return turns.slice(-MAX_ASK_AI_HISTORY_TURNS).map((turn) => ({
    question: turn.question.trim().slice(0, MAX_ASK_AI_HISTORY_QUESTION_CHARS),
    answer: turn.answer.trim().slice(0, MAX_ASK_AI_HISTORY_ANSWER_CHARS),
  }));
}

export function applyAskAiSuccess(
  state: AskAiPanelState,
  requestVideoId: string,
  nextResult: AskAiUiResultInput
): AskAiPanelState {
  if (!isCurrentAskAiVideo(state.activeVideoId, requestVideoId)) {
    return state;
  }

  const normalizedState: AskAiEvidenceState =
    nextResult.evidenceState ?? (nextResult.insufficientContext ? "insufficient" : "supported");
  const normalizedResult: AskAiUiResult = {
    ...nextResult,
    evidenceState: normalizedState,
    insufficientContext: normalizedState === "insufficient" ? true : nextResult.insufficientContext,
  };

  // Reset older turns automatically if backend moved to a newer transcriptVersion.
  const baseTurns =
    state.transcriptVersion !== null &&
    state.transcriptVersion !== normalizedResult.transcriptVersion
      ? []
      : state.turns;

  const updatedTurns = [...baseTurns, normalizedResult].slice(-8);

  return {
    ...state,
    question: "",
    turns: updatedTurns,
    result: normalizedResult,
    transcriptVersion: normalizedResult.transcriptVersion,
    staleClearedNotice: false,
    errorMsg: null,
  };
}

export function applyAskAiError(
  state: AskAiPanelState,
  requestVideoId: string,
  nextErrorMsg: string,
  options?: { resetTurnsOnConflict?: boolean }
): AskAiPanelState {
  if (!isCurrentAskAiVideo(state.activeVideoId, requestVideoId)) {
    return state;
  }
  if (options?.resetTurnsOnConflict) {
    return {
      ...state,
      turns: [],
      result: null,
      staleClearedNotice: true,
      errorMsg: nextErrorMsg,
    };
  }
  return {
    ...state,
    errorMsg: nextErrorMsg,
  };
}

export interface TranscriptSearchHitRow {
  cueIndex: number | null;
  startMs: number | null;
  endMs: number | null;
  snippet: string;
}

export interface TranscriptSearchPaginationState {
  offset: number;
  items: TranscriptSearchHitRow[];
  appendError: string | null;
}

export function createInitialTranscriptSearchState(): TranscriptSearchPaginationState {
  return {
    offset: 0,
    items: [],
    appendError: null,
  };
}

export function applyTranscriptSearchError(
  prev: TranscriptSearchPaginationState,
  errorMessage: string
): TranscriptSearchPaginationState {
  if (prev.offset === 0 || prev.items.length === 0) {
    return prev;
  }
  return {
    ...prev,
    appendError: errorMessage,
  };
}
