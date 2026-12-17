import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatAiTimestamp, sanitizeUiErrorMessage } from "@/lib/aiArtifacts";
import {
  MAX_ASK_AI_HISTORY_TURNS,
  applyAskAiError,
  applyAskAiSuccess,
  buildAskAiRequestHistory,
  clearAskAiConversation,
  isCurrentAskAiVideo,
  isValidAskAiQuestion,
  switchAskAiVideo,
  syncAskAiTranscriptVersion,
  type AskAiEvidenceState,
  type AskAiPanelState,
} from "@/lib/watchIntelligence";
import { trpc } from "@/lib/trpc";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  LoaderCircle,
  LogIn,
  MessageSquareQuote,
  RotateCcw,
  Send,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";

export interface AskVideoAiPanelProps {
  videoPublicId: string;
  videoStatus: string;
  hasTranscript: boolean;
  aiConfigured: boolean;
  askAiEnabled?: boolean;
  isOwner?: boolean;
  currentTranscriptVersion?: number | null;
  isAuthenticated: boolean;
  onSeekSeconds?: (seconds: number) => void;
  onConflictRefresh?: () => Promise<void>;
}

function getEvidenceBadge(state: AskAiEvidenceState) {
  switch (state) {
    case "supported":
      return {
        label: "Grounded",
        variant: "secondary" as const,
        Icon: CheckCircle2,
      };
    case "conflicting":
      return {
        label: "Conflicting Evidence",
        variant: "outline" as const,
        Icon: AlertTriangle,
      };
    case "insufficient":
      return {
        label: "Insufficient Evidence",
        variant: "outline" as const,
        Icon: Info,
      };
  }
}

export function AskVideoAiPanel({
  videoPublicId,
  videoStatus,
  hasTranscript,
  aiConfigured,
  askAiEnabled,
  isOwner = false,
  currentTranscriptVersion = null,
  isAuthenticated,
  onSeekSeconds,
  onConflictRefresh,
}: AskVideoAiPanelProps) {
  // Strictly ephemeral UI state: resets on video switch or version change, never saved to storage.
  const [panelState, setPanelState] = useState<AskAiPanelState>(() =>
    switchAskAiVideo(videoPublicId, currentTranscriptVersion)
  );
  const activeVideoIdRef = useRef(videoPublicId);
  activeVideoIdRef.current = videoPublicId;

  useEffect(() => {
    activeVideoIdRef.current = videoPublicId;
    setPanelState(switchAskAiVideo(videoPublicId, currentTranscriptVersion));
  }, [videoPublicId]);

  useEffect(() => {
    if (currentTranscriptVersion !== null) {
      setPanelState((prev) => syncAskAiTranscriptVersion(prev, currentTranscriptVersion));
    }
  }, [currentTranscriptVersion]);

  const askMutation = trpc.ai.askVideo.useMutation({
    onSuccess: (data, variables) => {
      if (!isCurrentAskAiVideo(activeVideoIdRef.current, variables.publicId)) {
        return;
      }
      setPanelState((prev) =>
        applyAskAiSuccess(prev, variables.publicId, {
          question: variables.question,
          answer: data.answer,
          evidenceState: data.evidenceState,
          insufficientContext: data.insufficientContext,
          citations: data.citations,
          provider: data.provider,
          model: data.model,
          transcriptVersion: data.transcriptVersion,
          cached: data.cached,
        })
      );
    },
    onError: async (err, variables) => {
      if (!isCurrentAskAiVideo(activeVideoIdRef.current, variables.publicId)) {
        return;
      }
      const code = err.data?.code;
      const safe = sanitizeUiErrorMessage(err.message) || "Unable to answer right now.";
      if (code === "CONFLICT") {
        setPanelState((prev) =>
          applyAskAiError(
            prev,
            variables.publicId,
            "The transcript or AI settings changed. Conversation history has been reset.",
            { resetTurnsOnConflict: true }
          )
        );
        if (isCurrentAskAiVideo(activeVideoIdRef.current, variables.publicId)) {
          await onConflictRefresh?.();
        }
        return;
      }
      setPanelState((prev) => applyAskAiError(prev, variables.publicId, safe));
    },
  });

  if (!aiConfigured) {
    return (
      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>Ask AI unavailable</AlertTitle>
        <AlertDescription>
          No external AI provider is configured on this server right now.
        </AlertDescription>
      </Alert>
    );
  }

  if (!hasTranscript) {
    return (
      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>Transcript required</AlertTitle>
        <AlertDescription>
          Ask AI answers questions only from this video&apos;s transcript. No transcript has been
          added yet.
        </AlertDescription>
      </Alert>
    );
  }

  if (videoStatus !== "ready") {
    return (
      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>Video still processing</AlertTitle>
        <AlertDescription>
          Ask AI becomes available once this video finishes processing.
        </AlertDescription>
      </Alert>
    );
  }

  if (askAiEnabled === false) {
    return (
      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>Ask AI disabled by creator</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>
            {isOwner
              ? "Enable external AI processing consent in Creator Studio to allow grounded Q&A on this video."
              : "External AI processing consent has not been enabled by the creator for this video."}
          </p>
          {isOwner && (
            <Button asChild size="sm" variant="outline">
              <Link href="/studio">Manage in Studio</Link>
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="rounded-lg border border-dashed border-border p-4 space-y-3">
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">Sign in to ask AI about this video</p>
          <p className="text-xs text-muted-foreground">
            Questions are answered directly from verified transcript excerpts and are never saved as
            chat history.
          </p>
        </div>
        <Button asChild size="sm" variant="outline" className="gap-1.5">
          <Link href="/auth">
            <LogIn className="h-3.5 w-3.5" />
            Sign In
          </Link>
        </Button>
      </div>
    );
  }

  const isPendingForActiveVideo =
    askMutation.isPending && askMutation.variables?.publicId === videoPublicId;
  const trimmedLength = panelState.question.trim().length;
  const canSubmit = isValidAskAiQuestion(panelState.question) && !isPendingForActiveVideo;
  const activeTranscriptVersion = panelState.transcriptVersion ?? currentTranscriptVersion ?? undefined;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const history = buildAskAiRequestHistory(panelState.turns);
    setPanelState((prev) => ({ ...prev, errorMsg: null, staleClearedNotice: false }));
    askMutation.mutate({
      publicId: videoPublicId,
      question: panelState.question.trim(),
      ...(history.length > 0 ? { history } : {}),
      ...(activeTranscriptVersion ? { expectedTranscriptVersion: activeTranscriptVersion } : {}),
    });
  };

  return (
    <div className="space-y-4">
      <div aria-live="polite" className="space-y-3">
        {panelState.staleClearedNotice && !panelState.errorMsg && (
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription>
              The video transcript was updated. Previous Q&amp;A turns were cleared automatically.
            </AlertDescription>
          </Alert>
        )}

        {panelState.turns.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              Ephemeral Q&amp;A ({panelState.turns.length} turn
              {panelState.turns.length === 1 ? "" : "s"} · up to {MAX_ASK_AI_HISTORY_TURNS} prior
              sent as follow-up context)
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={isPendingForActiveVideo}
              onClick={() => setPanelState((prev) => clearAskAiConversation(prev))}
              className="h-7 gap-1 px-2 text-xs"
            >
              <RotateCcw className="h-3 w-3" />
              Clear thread
            </Button>
          </div>
        )}

        {panelState.turns.map((turn, turnIdx) => {
          const badgeInfo = getEvidenceBadge(turn.evidenceState);
          const BadgeIcon = badgeInfo.Icon;

          return (
            <div
              key={`${turnIdx}-${turn.transcriptVersion}-${turn.question.slice(0, 20)}`}
              className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="text-xs font-medium text-muted-foreground min-w-0 flex-1">
                  Q: <span className="text-foreground">{turn.question}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <Badge variant={badgeInfo.variant} className="gap-1 text-[10px]">
                    <BadgeIcon className="h-3 w-3" />
                    {badgeInfo.label}
                  </Badge>
                  {turn.cached && (
                    <Badge variant="outline" className="text-[10px]">
                      Cached
                    </Badge>
                  )}
                </div>
              </div>

              {turn.evidenceState === "insufficient" && (
                <Alert>
                  <Info className="h-4 w-4" />
                  <AlertTitle>Insufficient transcript evidence</AlertTitle>
                  <AlertDescription>
                    The retrieved transcript passages did not verify enough evidence to answer this
                    question.
                  </AlertDescription>
                </Alert>
              )}

              {turn.evidenceState === "conflicting" && (
                <Alert>
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>Conflicting statements in transcript</AlertTitle>
                  <AlertDescription>
                    Distinct segments of this video contain differing statements. Review the cited
                    timestamps below.
                  </AlertDescription>
                </Alert>
              )}

              <p className="text-sm leading-relaxed text-foreground whitespace-pre-wrap">
                {turn.answer}
              </p>

              {turn.citations.length > 0 && (
                <div className="space-y-2 border-t border-border pt-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <MessageSquareQuote className="h-3.5 w-3.5 text-primary" />
                    Transcript Citations
                  </div>
                  <div className="space-y-1.5">
                    {turn.citations.map((citation, idx) => (
                      <div
                        key={`${idx}-${citation.startSeconds ?? "null"}-${citation.quote.slice(0, 20)}`}
                        className="flex items-start gap-2 rounded-md bg-background/80 px-2.5 py-2 text-xs"
                      >
                        {citation.startSeconds !== null ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (!isCurrentAskAiVideo(activeVideoIdRef.current, videoPublicId)) {
                                return;
                              }
                              onSeekSeconds?.(citation.startSeconds!);
                            }}
                            className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary tabular-nums hover:bg-primary hover:text-primary-foreground transition-colors"
                            title={`Jump to ${formatAiTimestamp(citation.startSeconds)}`}
                          >
                            {formatAiTimestamp(citation.startSeconds)}
                          </button>
                        ) : (
                          <Badge variant="outline" className="shrink-0 text-[10px]">
                            Quote
                          </Badge>
                        )}
                        <span className="text-muted-foreground italic leading-relaxed">
                          &ldquo;{citation.quote}&rdquo;
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                <span>{turn.provider}</span>
                <span>·</span>
                <span>{turn.model}</span>
                <span>·</span>
                <span>Transcript v{turn.transcriptVersion}</span>
              </div>
            </div>
          );
        })}

        {panelState.errorMsg && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{panelState.errorMsg}</AlertDescription>
          </Alert>
        )}
      </div>

      <form onSubmit={handleSubmit} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`ask-ai-input-${videoPublicId}`}
            className="text-xs font-medium text-foreground"
          >
            {panelState.turns.length > 0
              ? "Ask a follow-up grounded in this video's transcript"
              : "Ask a question grounded in this video's transcript"}
          </label>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {trimmedLength}/500
          </span>
        </div>
        <Textarea
          id={`ask-ai-input-${videoPublicId}`}
          rows={2}
          maxLength={500}
          value={panelState.question}
          disabled={isPendingForActiveVideo}
          onChange={(e) => {
            const nextQuestion = e.target.value;
            setPanelState((prev) => ({ ...prev, question: nextQuestion }));
          }}
          placeholder={
            panelState.turns.length > 0
              ? "Ask a follow-up question..."
              : "Example: What does the speaker say about indexing or performance?"
          }
          className="resize-none text-sm"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-muted-foreground">
            Answers are stateless and cleared when you leave or switch videos.
          </p>
          <Button type="submit" size="sm" disabled={!canSubmit} className="gap-1.5">
            {isPendingForActiveVideo ? (
              <>
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                Answering...
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                Ask AI
              </>
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
