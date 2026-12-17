import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatAiTimestamp, sanitizeUiErrorMessage } from "@/lib/aiArtifacts";
import {
  applyAskAiError,
  applyAskAiSuccess,
  isCurrentAskAiVideo,
  isValidAskAiQuestion,
  switchAskAiVideo,
  type AskAiPanelState,
} from "@/lib/watchIntelligence";
import { trpc } from "@/lib/trpc";
import { AlertCircle, Info, LoaderCircle, LogIn, MessageSquareQuote, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";

export interface AskVideoAiPanelProps {
  videoPublicId: string;
  videoStatus: string;
  hasTranscript: boolean;
  aiConfigured: boolean;
  isAuthenticated: boolean;
  onSeekSeconds?: (seconds: number) => void;
  onConflictRefresh?: () => Promise<void>;
}

export function AskVideoAiPanel({
  videoPublicId,
  videoStatus,
  hasTranscript,
  aiConfigured,
  isAuthenticated,
  onSeekSeconds,
  onConflictRefresh,
}: AskVideoAiPanelProps) {
  // Strictly ephemeral UI state: resets on video switch and never writes to localStorage.
  const [panelState, setPanelState] = useState<AskAiPanelState>(() =>
    switchAskAiVideo(videoPublicId)
  );
  const activeVideoIdRef = useRef(videoPublicId);
  activeVideoIdRef.current = videoPublicId;

  useEffect(() => {
    activeVideoIdRef.current = videoPublicId;
    setPanelState(switchAskAiVideo(videoPublicId));
  }, [videoPublicId]);

  const askMutation = trpc.ai.askVideo.useMutation({
    onSuccess: (data, variables) => {
      if (!isCurrentAskAiVideo(activeVideoIdRef.current, variables.publicId)) {
        return;
      }
      setPanelState((prev) =>
        applyAskAiSuccess(prev, variables.publicId, {
          question: variables.question,
          answer: data.answer,
          insufficientContext: data.insufficientContext,
          citations: data.citations,
          provider: data.provider,
          model: data.model,
          transcriptVersion: data.transcriptVersion,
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
            "The transcript or AI settings changed. Refreshing video details..."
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

  const isPendingForActiveVideo =
    askMutation.isPending && askMutation.variables?.publicId === videoPublicId;
  const trimmedLength = panelState.question.trim().length;
  const canSubmit = isValidAskAiQuestion(panelState.question) && !isPendingForActiveVideo;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setPanelState((prev) => ({ ...prev, errorMsg: null }));
    askMutation.mutate({
      publicId: videoPublicId,
      question: panelState.question.trim(),
    });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`ask-ai-input-${videoPublicId}`} className="text-xs font-medium text-foreground">
            Ask a question grounded in this video&apos;s transcript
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
          placeholder="Example: What does the speaker say about indexing or performance?"
          className="resize-none text-sm"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-muted-foreground">
            Answers are stateless and are not saved after leaving this page.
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

      <div aria-live="polite" className="space-y-3">
        {panelState.errorMsg && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{panelState.errorMsg}</AlertDescription>
          </Alert>
        )}

        {panelState.result && (
          <div className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-3">
            <div className="text-xs font-medium text-muted-foreground">
              Q: <span className="text-foreground">{panelState.result.question}</span>
            </div>

            {panelState.result.insufficientContext && (
              <Alert>
                <Info className="h-4 w-4" />
                <AlertTitle>Insufficient transcript evidence</AlertTitle>
                <AlertDescription>
                  The retrieved transcript passages did not directly answer this question.
                </AlertDescription>
              </Alert>
            )}

            <p className="text-sm leading-relaxed text-foreground whitespace-pre-wrap">
              {panelState.result.answer}
            </p>

            {panelState.result.citations.length > 0 && (
              <div className="space-y-2 border-t border-border pt-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <MessageSquareQuote className="h-3.5 w-3.5 text-primary" />
                  Transcript Citations
                </div>
                <div className="space-y-1.5">
                  {panelState.result.citations.map((citation, idx) => (
                    <div
                      key={`${idx}-${citation.startSeconds ?? "null"}-${citation.quote.slice(0, 20)}`}
                      className="flex items-start gap-2 rounded-md bg-background/80 px-2.5 py-2 text-xs"
                    >
                      {citation.startSeconds !== null ? (
                        <button
                          type="button"
                          onClick={() => onSeekSeconds?.(citation.startSeconds!)}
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
              <span>{panelState.result.provider}</span>
              <span>·</span>
              <span>{panelState.result.model}</span>
              <span>·</span>
              <span>Transcript v{panelState.result.transcriptVersion}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
