import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { formatRelativeDate } from "@/lib/format";
import { submitSafely } from "@/lib/pagination";
import {
  type DialogAsyncSession,
  type TranscriptInputFormat,
  type TranscriptModeTab,
  TranscriptDialogSessionTracker,
  createInitialTranscriptDraftState,
  makeTranscriptDialogScopeKey,
  transcriptDialogReducer,
} from "@/lib/transcriptDialogState";
import { invalidateStudioAiCaches } from "@/lib/studioAi";
import { trpc } from "@/lib/trpc";
import { AlertCircle, CheckCircle2, FileText, LoaderCircle, ShieldCheck, Sparkles, Subtitles, Trash2, Upload } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";

const MAX_CLIENT_TRANSCRIPT_BYTES = 512 * 1024;

const LANGUAGE_OPTIONS = [
  { value: "en", label: "English (en)" },
  { value: "es", label: "Spanish (es)" },
  { value: "fr", label: "French (fr)" },
  { value: "de", label: "German (de)" },
  { value: "hi", label: "Hindi (hi)" },
  { value: "ja", label: "Japanese (ja)" },
  { value: "ko", label: "Korean (ko)" },
  { value: "pt", label: "Portuguese (pt)" },
  { value: "zh", label: "Chinese (zh)" },
] as const;

function formatSourceLabel(sourceType: string): string {
  switch (sourceType) {
    case "creator_vtt":
      return "WebVTT Captions";
    case "creator_srt":
      return "SRT Captions";
    case "creator_text":
      return "Plain-Text Transcript";
    case "provider_stt":
      return "Speech-to-Text";
    default:
      return sourceType;
  }
}

export interface TranscriptManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  videoPublicId: string;
  videoTitle: string;
  onOpenAiStudio?: () => void;
}

export function TranscriptManagerDialog({
  open,
  onOpenChange,
  videoPublicId,
  videoTitle,
  onOpenAiStudio,
}: TranscriptManagerDialogProps) {
  const utils = trpc.useUtils();
  const transcriptQuery = trpc.transcript.get.useQuery(
    { publicId: videoPublicId },
    { enabled: open && Boolean(videoPublicId), retry: false }
  );

  const scopeKey = makeTranscriptDialogScopeKey(open, videoPublicId);
  const [draft, dispatch] = useReducer(
    transcriptDialogReducer,
    scopeKey,
    (initialScope) => createInitialTranscriptDraftState(initialScope, 0)
  );
  const effectiveDraft =
    draft.scopeKey === scopeKey
      ? draft
      : createInitialTranscriptDraftState(scopeKey, draft.fileInputGeneration + 1);

  const sessionTrackerRef = useRef(new TranscriptDialogSessionTracker());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [activeSessionId, setActiveSessionId] = useState(0);
  const [pendingSessionId, setPendingSessionId] = useState<number | null>(null);

  const existing = transcriptQuery.data?.transcript ?? null;

  useEffect(() => {
    const session = sessionTrackerRef.current.sync(open, videoPublicId);
    setActiveSessionId(session.id);
    dispatch({ type: "SYNC_SCOPE", open, videoPublicId });
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    return () => {
      sessionTrackerRef.current.invalidate(session.id);
    };
  }, [open, videoPublicId]);

  useEffect(() => {
    if (!open || !videoPublicId || !transcriptQuery.data) {
      return;
    }
    const targetScopeKey = makeTranscriptDialogScopeKey(open, videoPublicId);
    dispatch({
      type: "APPLY_EXISTING_METADATA",
      scopeKey: targetScopeKey,
      existing: existing
        ? {
            version: existing.version,
            language: existing.language || "en",
            sourceType: existing.sourceType,
            allowExternalAi: Boolean(existing.allowExternalAi),
          }
        : null,
    });
  }, [
    open,
    videoPublicId,
    transcriptQuery.data,
    existing?.version,
    existing?.language,
    existing?.allowExternalAi,
    existing?.sourceType,
  ]);

  const invalidateForVideo = async (targetPublicId: string) => {
    await invalidateStudioAiCaches(
      {
        invalidateTranscript: (input) => utils.transcript.get.invalidate(input),
        invalidateVideoById: (input) => utils.video.getById.invalidate(input),
        invalidateVideoListMine: () => utils.video.listMine.invalidate(),
        invalidateIntelligence: (input) => utils.ai.getVideoIntelligence.invalidate(input),
        invalidateVideoTranscriptSearch: (input) => utils.ai.searchVideoTranscript.invalidate(input),
        invalidateMyTranscriptSearch: () => utils.ai.searchMyTranscripts.invalidate(),
        invalidatePublicTranscriptSearch: () => utils.ai.searchTranscripts.invalidate(),
      },
      targetPublicId
    );
  };

  const saveMutation = trpc.transcript.save.useMutation();
  const consentMutation = trpc.transcript.updateConsent.useMutation();
  const deleteMutation = trpc.transcript.delete.useMutation();

  const runSessionAction = async (
    action: (session: DialogAsyncSession, targetPublicId: string) => Promise<void>
  ) => {
    const requestSession = sessionTrackerRef.current.current();
    const targetPublicId = videoPublicId;
    if (!sessionTrackerRef.current.isCurrent(requestSession.id, targetPublicId)) {
      return;
    }

    setPendingSessionId(requestSession.id);
    try {
      await action(requestSession, targetPublicId);
    } finally {
      setPendingSessionId((prev) => (prev === requestSession.id ? null : prev));
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    const requestSession = sessionTrackerRef.current.current();
    const targetPublicId = videoPublicId;
    dispatch({ type: "SET_ERROR", errorMsg: "" });

    const clearFileInput = () => {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    };

    if (file.size === 0) {
      clearFileInput();
      dispatch({ type: "SET_ERROR", errorMsg: "Selected file is empty." });
      return;
    }
    if (file.size > MAX_CLIENT_TRANSCRIPT_BYTES) {
      clearFileInput();
      dispatch({ type: "SET_ERROR", errorMsg: "Caption file exceeds the 512 KB maximum size." });
      return;
    }

    const lowerName = file.name.toLowerCase();
    let nextFormat: "vtt" | "srt";
    if (lowerName.endsWith(".srt")) {
      nextFormat = "srt";
    } else if (lowerName.endsWith(".vtt")) {
      nextFormat = "vtt";
    } else {
      clearFileInput();
      dispatch({
        type: "SET_ERROR",
        errorMsg: "Select a valid .vtt or .srt caption file, or switch to Paste Transcript.",
      });
      return;
    }

    try {
      const text = await file.text();
      if (!sessionTrackerRef.current.isCurrent(requestSession.id, targetPublicId)) {
        return;
      }
      if (text.includes("\uFFFD")) {
        clearFileInput();
        dispatch({
          type: "SET_ERROR",
          errorMsg: "File does not appear to be valid UTF-8 text.",
        });
        return;
      }
      dispatch({
        type: "SET_SELECTED_FILE",
        fileName: file.name,
        content: text,
        format: nextFormat,
      });
    } catch {
      if (!sessionTrackerRef.current.isCurrent(requestSession.id, targetPublicId)) {
        return;
      }
      clearFileInput();
      dispatch({ type: "SET_ERROR", errorMsg: "Unable to read selected file." });
    }
  };

  const handleSave = () => {
    dispatch({ type: "SET_ERROR", errorMsg: "" });
    if (!effectiveDraft.content.trim()) {
      dispatch({
        type: "SET_ERROR",
        errorMsg: "Provide a caption file or paste transcript text before saving.",
      });
      return;
    }
    const payload = {
      publicId: videoPublicId,
      format: effectiveDraft.format,
      content: effectiveDraft.content,
      language: effectiveDraft.language,
      allowExternalAi: effectiveDraft.allowExternalAi,
    };

    void submitSafely(() =>
      runSessionAction(async (session, targetPublicId) => {
        try {
          const res = await saveMutation.mutateAsync(payload);
          await invalidateForVideo(targetPublicId);
          if (!sessionTrackerRef.current.isCurrent(session.id, targetPublicId)) {
            return;
          }
          toast.success(
            res.unchanged
              ? "Transcript is already up to date."
              : `Saved captions/transcript (v${res.transcript.version})`
          );
          dispatch({ type: "CLEAR_DRAFT_AFTER_SAVE" });
          if (fileInputRef.current) {
            fileInputRef.current.value = "";
          }
        } catch (err) {
          if (!sessionTrackerRef.current.isCurrent(session.id, targetPublicId)) {
            return;
          }
          const message =
            err instanceof Error ? err.message : "Could not validate or save transcript.";
          dispatch({
            type: "SET_ERROR",
            errorMsg: message || "Could not validate or save transcript.",
          });
        }
      })
    );
  };

  const handleToggleExistingConsent = (next: boolean) => {
    dispatch({ type: "SET_ALLOW_EXTERNAL_AI", allowExternalAi: next });
    if (existing && !effectiveDraft.content.trim()) {
      void submitSafely(() =>
        runSessionAction(async (session, targetPublicId) => {
          try {
            const updated = await consentMutation.mutateAsync({
              publicId: targetPublicId,
              allowExternalAi: next,
            });
            await invalidateForVideo(targetPublicId);
            if (!sessionTrackerRef.current.isCurrent(session.id, targetPublicId)) {
              return;
            }
            dispatch({ type: "SET_ERROR", errorMsg: "" });
            toast.success(
              updated.allowExternalAi
                ? "External AI processing consent granted."
                : "External AI processing consent revoked."
            );
          } catch (err) {
            if (!sessionTrackerRef.current.isCurrent(session.id, targetPublicId)) {
              return;
            }
            const message =
              err instanceof Error ? err.message : "Could not update consent.";
            dispatch({
              type: "SET_ERROR",
              errorMsg: message || "Could not update consent.",
            });
          }
        })
      );
    }
  };

  const handleConfirmDelete = () => {
    void submitSafely(() =>
      runSessionAction(async (session, targetPublicId) => {
        try {
          await deleteMutation.mutateAsync({ publicId: targetPublicId });
          await invalidateForVideo(targetPublicId);
          if (!sessionTrackerRef.current.isCurrent(session.id, targetPublicId)) {
            return;
          }
          dispatch({ type: "CLEAR_DRAFT_AFTER_DELETE" });
          if (fileInputRef.current) {
            fileInputRef.current.value = "";
          }
          toast.success("Transcript deleted.");
        } catch (err) {
          if (!sessionTrackerRef.current.isCurrent(session.id, targetPublicId)) {
            return;
          }
          dispatch({ type: "SET_CONFIRM_DELETE_OPEN", open: false });
          const message =
            err instanceof Error ? err.message : "Could not delete transcript.";
          dispatch({
            type: "SET_ERROR",
            errorMsg: message || "Could not delete transcript.",
          });
        }
      })
    );
  };

  const isBusy =
    pendingSessionId !== null &&
    pendingSessionId === activeSessionId &&
    (saveMutation.isPending || consentMutation.isPending || deleteMutation.isPending);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Subtitles className="h-5 w-5 text-primary" />
              Captions &amp; Transcript
            </DialogTitle>
            <DialogDescription className="line-clamp-1">{videoTitle}</DialogDescription>
          </DialogHeader>

          {transcriptQuery.isLoading ? (
            <div className="space-y-3 py-2">
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-36 w-full rounded-lg" />
            </div>
          ) : transcriptQuery.isError ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                {transcriptQuery.error?.message || "Unable to load transcript details."}
              </AlertDescription>
            </Alert>
          ) : (
            <div className="space-y-4">
              {/* Current transcript status summary */}
              <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
                {existing ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="default" className="gap-1">
                          <CheckCircle2 className="h-3 w-3" />
                          {formatSourceLabel(existing.sourceType)}
                        </Badge>
                        <Badge variant="secondary">v{existing.version}</Badge>
                        <Badge variant="outline">{existing.language}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {existing.hasTimestamps
                          ? `${existing.cueCount.toLocaleString()} timed cues`
                          : "Plain text (no timestamps)"}{" "}
                        · {existing.wordCount.toLocaleString()} words · Updated{" "}
                        {formatRelativeDate(existing.updatedAt)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => dispatch({ type: "SET_CONFIRM_DELETE_OPEN", open: true })}
                      className="text-destructive hover:text-destructive gap-1.5"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No captions or transcript saved yet. Upload a <code>.vtt</code>/<code>.srt</code>{" "}
                    file or paste transcript text below. No AI API key is needed.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="transcript-lang">Caption Language</Label>
                  <Select
                    value={effectiveDraft.language}
                    onValueChange={(val) => dispatch({ type: "SET_LANGUAGE", language: val })}
                    disabled={isBusy}
                  >
                    <SelectTrigger id="transcript-lang">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LANGUAGE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="transcript-format">Input Format</Label>
                  <Select
                    value={effectiveDraft.format}
                    onValueChange={(v) =>
                      dispatch({ type: "SET_FORMAT", format: v as TranscriptInputFormat })
                    }
                    disabled={isBusy}
                  >
                    <SelectTrigger id="transcript-format">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="vtt">WebVTT (.vtt)</SelectItem>
                      <SelectItem value="srt">SubRip (.srt)</SelectItem>
                      <SelectItem value="text">Plain Text (transcript only)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <Tabs
                value={effectiveDraft.modeTab}
                onValueChange={(val) =>
                  dispatch({ type: "SET_MODE_TAB", modeTab: val as TranscriptModeTab })
                }
              >
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="upload" className="gap-1.5">
                    <Upload className="h-3.5 w-3.5" /> Upload .vtt / .srt
                  </TabsTrigger>
                  <TabsTrigger value="paste" className="gap-1.5">
                    <FileText className="h-3.5 w-3.5" /> Paste Content
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="upload" className="mt-3 space-y-2">
                  <Input
                    key={effectiveDraft.fileInputGeneration}
                    ref={fileInputRef}
                    type="file"
                    accept=".vtt,.srt,text/vtt,application/x-subrip"
                    disabled={isBusy}
                    onChange={(e) => void handleFileChange(e.target.files?.[0])}
                  />
                  {effectiveDraft.selectedFileName && (
                    <p className="text-xs text-muted-foreground">
                      Loaded{" "}
                      <span className="font-medium text-foreground">
                        {effectiveDraft.selectedFileName}
                      </span>{" "}
                      ({effectiveDraft.content.length.toLocaleString()} chars)
                    </p>
                  )}
                </TabsContent>

                <TabsContent value="paste" className="mt-3 space-y-2">
                  <Textarea
                    rows={7}
                    value={effectiveDraft.content}
                    disabled={isBusy}
                    onChange={(e) => dispatch({ type: "SET_CONTENT", content: e.target.value })}
                    placeholder={
                      effectiveDraft.format === "vtt"
                        ? "WEBVTT\n\n00:00:00.000 --> 00:00:04.500\nWelcome to this lesson..."
                        : effectiveDraft.format === "srt"
                          ? "1\n00:00:00,000 --> 00:00:04,500\nWelcome to this lesson..."
                          : "Paste your transcript text here..."
                    }
                    className="font-mono text-xs"
                  />
                </TabsContent>
              </Tabs>

              {/* Explicit Consent for Future External AI Processing */}
              <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                <div className="space-y-1">
                  <Label
                    htmlFor="ai-consent-switch"
                    className="flex items-center gap-1.5 text-sm font-medium"
                  >
                    <ShieldCheck className="h-4 w-4 text-primary" />
                    Allow External AI Processing ({transcriptQuery.data?.disclosureVersion ?? "v1"})
                  </Label>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Optional ({transcriptQuery.data?.consentPurpose ?? "ai_video_intelligence"}).
                    Grants permission for AI features to send this video&apos;s transcript to a
                    configured external AI provider (OpenAI, Gemini, or Manus), regardless of
                    video visibility. Revoking consent cancels active AI jobs and hides AI insights
                    from viewers.
                  </p>
                  {existing?.externalAiConsentAt && (
                    <p className="text-[11px] text-muted-foreground">
                      Consent recorded {formatRelativeDate(existing.externalAiConsentAt)}
                    </p>
                  )}
                </div>
                <Switch
                  id="ai-consent-switch"
                  checked={effectiveDraft.allowExternalAi}
                  disabled={isBusy}
                  onCheckedChange={handleToggleExistingConsent}
                />
              </div>

              {effectiveDraft.errorMsg && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{effectiveDraft.errorMsg}</AlertDescription>
                </Alert>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            {existing && onOpenAiStudio && (
              <Button
                type="button"
                variant="secondary"
                disabled={isBusy}
                onClick={onOpenAiStudio}
                className="gap-1.5 sm:mr-auto"
              >
                <Sparkles className="h-4 w-4 text-primary" />
                Open AI Studio
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button
              type="button"
              disabled={isBusy || !effectiveDraft.content.trim()}
              onClick={handleSave}
              className="gap-1.5"
            >
              {isBusy && saveMutation.isPending && (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              )}
              {existing ? "Replace Transcript" : "Save Transcript"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={effectiveDraft.confirmDeleteOpen}
        onOpenChange={(nextOpen) => dispatch({ type: "SET_CONFIRM_DELETE_OPEN", open: nextOpen })}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete captions &amp; transcript?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the captions and transcript segments for &ldquo;{videoTitle}
              &rdquo;. You can upload a new transcript later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleConfirmDelete}
            >
              Delete Transcript
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
