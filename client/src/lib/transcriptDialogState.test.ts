import { describe, expect, it } from "vitest";
import {
  TranscriptDialogSessionTracker,
  createInitialTranscriptDraftState,
  makeTranscriptDialogScopeKey,
  transcriptDialogReducer,
  type ExistingTranscriptMetadata,
} from "./transcriptDialogState";

describe("transcriptDialogState isolation", () => {
  it("clears unsaved content, file selection, modeTab, and errorMsg when dialog closes and reopens for the same video", () => {
    const scopeA = makeTranscriptDialogScopeKey(true, "vid-A");
    let state = createInitialTranscriptDraftState(scopeA, 0);

    // Populate unsaved draft state across all fields
    state = transcriptDialogReducer(state, { type: "SET_MODE_TAB", modeTab: "paste" });
    state = transcriptDialogReducer(state, {
      type: "SET_SELECTED_FILE",
      fileName: "video-a.srt",
      content: "1\n00:00:01,000 --> 00:00:02,000\nDraft A\n",
      format: "srt",
    });
    state = transcriptDialogReducer(state, {
      type: "SET_ERROR",
      errorMsg: "Simulated validation error",
    });
    state = transcriptDialogReducer(state, {
      type: "SET_CONFIRM_DELETE_OPEN",
      open: true,
    });

    expect(state.modeTab).toBe("paste");
    expect(state.selectedFileName).toBe("video-a.srt");
    expect(state.content).toContain("Draft A");
    expect(state.errorMsg).toBe("Simulated validation error");
    expect(state.confirmDeleteOpen).toBe(true);

    // Close dialog
    state = transcriptDialogReducer(state, {
      type: "SYNC_SCOPE",
      open: false,
      videoPublicId: "vid-A",
    });

    expect(state.scopeKey).toBe("closed");
    expect(state.content).toBe("");
    expect(state.selectedFileName).toBeNull();
    expect(state.modeTab).toBe("upload");
    expect(state.format).toBe("vtt");
    expect(state.errorMsg).toBe("");
    expect(state.confirmDeleteOpen).toBe(false);
    expect(state.fileInputGeneration).toBe(1);

    // Reopen same video: must start with a clean draft while applying server metadata
    state = transcriptDialogReducer(state, {
      type: "SYNC_SCOPE",
      open: true,
      videoPublicId: "vid-A",
    });
    expect(state.scopeKey).toBe("open:vid-A");
    expect(state.content).toBe("");
    expect(state.selectedFileName).toBeNull();
    expect(state.modeTab).toBe("upload");
    expect(state.errorMsg).toBe("");
    expect(state.fileInputGeneration).toBe(2);

    const serverMetaA: ExistingTranscriptMetadata = {
      version: 2,
      language: "es",
      sourceType: "creator_vtt",
      allowExternalAi: true,
    };
    state = transcriptDialogReducer(state, {
      type: "APPLY_EXISTING_METADATA",
      scopeKey: "open:vid-A",
      existing: serverMetaA,
    });

    expect(state.language).toBe("es");
    expect(state.format).toBe("vtt");
    expect(state.allowExternalAi).toBe(true);
    expect(state.content).toBe("");
  });

  it("isolates draft state when switching directly from video A to video B without closing", () => {
    let state = createInitialTranscriptDraftState(makeTranscriptDialogScopeKey(true, "vid-A"), 0);

    state = transcriptDialogReducer(state, {
      type: "APPLY_EXISTING_METADATA",
      scopeKey: "open:vid-A",
      existing: {
        version: 1,
        language: "fr",
        sourceType: "creator_srt",
        allowExternalAi: true,
      },
    });
    state = transcriptDialogReducer(state, { type: "SET_MODE_TAB", modeTab: "paste" });
    state = transcriptDialogReducer(state, {
      type: "SET_SELECTED_FILE",
      fileName: "leaked-from-a.srt",
      content: "Secret unsaved transcript for Video A",
      format: "srt",
    });
    state = transcriptDialogReducer(state, {
      type: "SET_ERROR",
      errorMsg: "Parse failed for A",
    });

    // Switch directly to video B while dialog stays open
    state = transcriptDialogReducer(state, {
      type: "SYNC_SCOPE",
      open: true,
      videoPublicId: "vid-B",
    });

    expect(state.scopeKey).toBe("open:vid-B");
    expect(state.content).toBe("");
    expect(state.selectedFileName).toBeNull();
    expect(state.modeTab).toBe("upload");
    expect(state.errorMsg).toBe("");
    expect(state.language).toBe("en");
    expect(state.format).toBe("vtt");
    expect(state.allowExternalAi).toBe(false);
    expect(state.fileInputGeneration).toBe(1);

    // Apply video B's saved server transcript metadata
    state = transcriptDialogReducer(state, {
      type: "APPLY_EXISTING_METADATA",
      scopeKey: "open:vid-B",
      existing: {
        version: 4,
        language: "ja",
        sourceType: "creator_text",
        allowExternalAi: false,
      },
    });

    expect(state.language).toBe("ja");
    expect(state.format).toBe("text");
    expect(state.allowExternalAi).toBe(false);
    expect(state.content).toBe("");
    expect(state.selectedFileName).toBeNull();
  });

  it("does not unexpectedly reset draft during normal typing, format changes, or matching background refetches", () => {
    let state = createInitialTranscriptDraftState(makeTranscriptDialogScopeKey(true, "vid-A"), 0);

    // Same-scope SYNC_SCOPE is a no-op
    const unchanged = transcriptDialogReducer(state, {
      type: "SYNC_SCOPE",
      open: true,
      videoPublicId: "vid-A",
    });
    expect(unchanged).toBe(state);

    // User switches to paste, picks SRT format, and types content
    state = transcriptDialogReducer(state, { type: "SET_MODE_TAB", modeTab: "paste" });
    state = transcriptDialogReducer(state, { type: "SET_FORMAT", format: "srt" });
    state = transcriptDialogReducer(state, {
      type: "SET_CONTENT",
      content: "1\n00:00:00,000 --> 00:00:03,000\nStill editing\n",
    });

    // A background query resolves for existing server v1 (creator_vtt) while user has an active draft:
    // it must preserve user's selected draft content and input format.
    state = transcriptDialogReducer(state, {
      type: "APPLY_EXISTING_METADATA",
      scopeKey: "open:vid-A",
      existing: {
        version: 1,
        language: "de",
        sourceType: "creator_vtt",
        allowExternalAi: true,
      },
    });

    expect(state.content).toContain("Still editing");
    expect(state.format).toBe("srt");
    expect(state.modeTab).toBe("paste");
    expect(state.allowExternalAi).toBe(true);
  });

  it("ignores stale query metadata for a previous video", () => {
    let state = createInitialTranscriptDraftState(makeTranscriptDialogScopeKey(true, "vid-B"), 0);
    state = transcriptDialogReducer(state, {
      type: "SET_CONTENT",
      content: "Video B draft text",
    });

    const afterStaleMeta = transcriptDialogReducer(state, {
      type: "APPLY_EXISTING_METADATA",
      scopeKey: "open:vid-A",
      existing: {
        version: 9,
        language: "ko",
        sourceType: "creator_vtt",
        allowExternalAi: true,
      },
    });

    expect(afterStaleMeta).toBe(state);
    expect(afterStaleMeta.content).toBe("Video B draft text");
    expect(afterStaleMeta.language).toBe("en");
  });

  it("blocks stale async file reads and mutations when closing, reopening, or switching videos", () => {
    const tracker = new TranscriptDialogSessionTracker();

    const sessionA = tracker.sync(true, "vid-A");
    expect(tracker.isCurrent(sessionA.id, "vid-A")).toBe(true);

    // Switch directly to video B while an async operation from video A is still in flight
    tracker.invalidate(sessionA.id);
    const sessionB = tracker.sync(true, "vid-B");

    expect(tracker.isCurrent(sessionA.id, "vid-A")).toBe(false);
    expect(tracker.isCurrent(sessionA.id)).toBe(false);
    expect(tracker.isCurrent(sessionB.id, "vid-B")).toBe(true);

    // Close and reopen the SAME video B: previous sessionB id must still be rejected
    tracker.invalidate(sessionB.id);
    const closedSession = tracker.sync(false, "vid-B");
    expect(tracker.isCurrent(closedSession.id)).toBe(false);

    const reopenedB = tracker.sync(true, "vid-B");
    expect(tracker.isCurrent(sessionB.id, "vid-B")).toBe(false);
    expect(tracker.isCurrent(reopenedB.id, "vid-B")).toBe(true);
  });
});
