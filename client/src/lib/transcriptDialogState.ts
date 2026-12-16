export type TranscriptModeTab = "upload" | "paste";
export type TranscriptInputFormat = "vtt" | "srt" | "text";

export interface ExistingTranscriptMetadata {
  version: number;
  language: string;
  sourceType: string;
  allowExternalAi: boolean;
}

export interface TranscriptDialogDraftState {
  scopeKey: string;
  modeTab: TranscriptModeTab;
  format: TranscriptInputFormat;
  language: string;
  content: string;
  selectedFileName: string | null;
  allowExternalAi: boolean;
  errorMsg: string;
  confirmDeleteOpen: boolean;
  fileInputGeneration: number;
  syncedMetaKey: string | null;
}

export type TranscriptDialogAction =
  | { type: "SYNC_SCOPE"; open: boolean; videoPublicId: string }
  | { type: "SET_MODE_TAB"; modeTab: TranscriptModeTab }
  | { type: "SET_FORMAT"; format: TranscriptInputFormat }
  | { type: "SET_LANGUAGE"; language: string }
  | { type: "SET_CONTENT"; content: string }
  | { type: "SET_SELECTED_FILE"; fileName: string; content: string; format: "vtt" | "srt" }
  | { type: "SET_ALLOW_EXTERNAL_AI"; allowExternalAi: boolean }
  | { type: "SET_ERROR"; errorMsg: string }
  | { type: "SET_CONFIRM_DELETE_OPEN"; open: boolean }
  | { type: "CLEAR_DRAFT_AFTER_SAVE" }
  | { type: "CLEAR_DRAFT_AFTER_DELETE" }
  | {
      type: "APPLY_EXISTING_METADATA";
      scopeKey: string;
      existing: ExistingTranscriptMetadata | null;
    };

export function makeTranscriptDialogScopeKey(open: boolean, videoPublicId: string): string {
  return open && videoPublicId ? `open:${videoPublicId}` : "closed";
}

export function mapSourceTypeToInputFormat(sourceType: string): TranscriptInputFormat {
  if (sourceType === "creator_srt") return "srt";
  if (sourceType === "creator_text") return "text";
  return "vtt";
}

export function createInitialTranscriptDraftState(
  scopeKey = "closed",
  fileInputGeneration = 0
): TranscriptDialogDraftState {
  return {
    scopeKey,
    modeTab: "upload",
    format: "vtt",
    language: "en",
    content: "",
    selectedFileName: null,
    allowExternalAi: false,
    errorMsg: "",
    confirmDeleteOpen: false,
    fileInputGeneration,
    syncedMetaKey: null,
  };
}

export function transcriptDialogReducer(
  state: TranscriptDialogDraftState,
  action: TranscriptDialogAction
): TranscriptDialogDraftState {
  switch (action.type) {
    case "SYNC_SCOPE": {
      const nextScopeKey = makeTranscriptDialogScopeKey(action.open, action.videoPublicId);
      if (state.scopeKey === nextScopeKey && nextScopeKey !== "closed") {
        return state;
      }
      if (state.scopeKey === "closed" && nextScopeKey === "closed") {
        return state;
      }
      return createInitialTranscriptDraftState(nextScopeKey, state.fileInputGeneration + 1);
    }

    case "SET_MODE_TAB":
      return {
        ...state,
        modeTab: action.modeTab,
        errorMsg: "",
      };

    case "SET_FORMAT":
      return {
        ...state,
        format: action.format,
      };

    case "SET_LANGUAGE":
      return {
        ...state,
        language: action.language,
      };

    case "SET_CONTENT":
      return {
        ...state,
        content: action.content,
      };

    case "SET_SELECTED_FILE":
      return {
        ...state,
        format: action.format,
        content: action.content,
        selectedFileName: action.fileName,
        errorMsg: "",
      };

    case "SET_ALLOW_EXTERNAL_AI":
      return {
        ...state,
        allowExternalAi: action.allowExternalAi,
      };

    case "SET_ERROR":
      return {
        ...state,
        errorMsg: action.errorMsg,
      };

    case "SET_CONFIRM_DELETE_OPEN":
      return {
        ...state,
        confirmDeleteOpen: action.open,
      };

    case "CLEAR_DRAFT_AFTER_SAVE":
      return {
        ...state,
        content: "",
        selectedFileName: null,
        errorMsg: "",
        fileInputGeneration: state.fileInputGeneration + 1,
      };

    case "CLEAR_DRAFT_AFTER_DELETE":
      return {
        ...state,
        content: "",
        selectedFileName: null,
        errorMsg: "",
        confirmDeleteOpen: false,
        allowExternalAi: false,
        fileInputGeneration: state.fileInputGeneration + 1,
      };

    case "APPLY_EXISTING_METADATA": {
      if (action.scopeKey === "closed" || state.scopeKey !== action.scopeKey) {
        return state;
      }

      if (!action.existing) {
        const metaKey = `${action.scopeKey}:none`;
        if (state.syncedMetaKey === metaKey) {
          return state;
        }
        return {
          ...state,
          allowExternalAi: false,
          syncedMetaKey: metaKey,
        };
      }

      const metaKey = [
        action.scopeKey,
        action.existing.version,
        action.existing.language,
        action.existing.sourceType,
        action.existing.allowExternalAi ? "1" : "0",
      ].join(":");

      if (state.syncedMetaKey === metaKey) {
        return state;
      }

      // Preserve a user's selected file format or active unsaved draft when a background
      // refetch returns matching version metadata; only initialize defaults when opening
      // or when saved transcript version changes.
      const hasUnsavedDraft = state.content.length > 0 || state.selectedFileName !== null;

      return {
        ...state,
        language: hasUnsavedDraft ? state.language : action.existing.language || "en",
        format: hasUnsavedDraft
          ? state.format
          : mapSourceTypeToInputFormat(action.existing.sourceType),
        allowExternalAi: Boolean(action.existing.allowExternalAi),
        syncedMetaKey: metaKey,
      };
    }

    default:
      return state;
  }
}

export interface DialogAsyncSession {
  id: number;
  videoPublicId: string;
  open: boolean;
}

/**
 * Tracks dialog open/video sessions so asynchronous file reads and mutations from
 * a closed or previously selected video cannot overwrite the active video's UI state.
 */
export class TranscriptDialogSessionTracker {
  private nextId = 0;
  private active: DialogAsyncSession = {
    id: 0,
    videoPublicId: "",
    open: false,
  };

  sync(open: boolean, videoPublicId: string): DialogAsyncSession {
    if (
      this.active.open === open &&
      this.active.videoPublicId === videoPublicId
    ) {
      return this.active;
    }

    this.nextId += 1;
    this.active = {
      id: this.nextId,
      videoPublicId: open ? videoPublicId : "",
      open,
    };
    return this.active;
  }

  current(): DialogAsyncSession {
    return this.active;
  }

  isCurrent(sessionId: number, videoPublicId?: string): boolean {
    if (!this.active.open || this.active.id !== sessionId) {
      return false;
    }
    if (videoPublicId !== undefined && this.active.videoPublicId !== videoPublicId) {
      return false;
    }
    return true;
  }

  invalidate(sessionId: number): void {
    if (this.active.id === sessionId && this.active.open) {
      this.nextId += 1;
      this.active = {
        id: this.nextId,
        videoPublicId: "",
        open: false,
      };
    }
  }
}
