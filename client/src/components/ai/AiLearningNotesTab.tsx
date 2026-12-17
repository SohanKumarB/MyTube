import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatAiTimestamp, parseLearningNotesPayload } from "@/lib/aiArtifacts";
import { AlertCircle, BookOpen, HelpCircle, Info, ListChecks } from "lucide-react";

export interface AiLearningNotesTabProps {
  artifact?: {
    status: string;
    provider: string | null;
    model: string | null;
    transcriptVersion: number;
    payload: unknown;
    isStale?: boolean;
  } | null;
  hasTranscript: boolean;
  isOwner: boolean;
  activeJobStatus?: string | null;
  onSeekSeconds?: (seconds: number) => void;
}

export function AiLearningNotesTab({
  artifact,
  hasTranscript,
  isOwner,
  activeJobStatus,
  onSeekSeconds,
}: AiLearningNotesTabProps) {
  if (!artifact) {
    return (
      <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground space-y-1">
        <p className="font-medium text-foreground">Learning notes not available</p>
        <p>
          {activeJobStatus === "queued" || activeJobStatus === "processing"
            ? "Learning notes are currently being generated."
            : !hasTranscript
              ? "Learning notes require a transcript for this video."
              : isOwner
                ? "Generate learning notes from Creator Studio once external AI consent is enabled."
                : "The creator has not published AI learning notes for this video yet."}
        </p>
      </div>
    );
  }

  const parsed = parseLearningNotesPayload(artifact.payload);
  if (!parsed.ok) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>Invalid learning notes format</AlertTitle>
        <AlertDescription>
          This AI learning notes payload could not be validated safely.
        </AlertDescription>
      </Alert>
    );
  }

  const notes = parsed.data;

  return (
    <div className="space-y-4">
      {isOwner && artifact.isStale && (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>Outdated learning notes</AlertTitle>
          <AlertDescription>
            These notes belong to an earlier transcript version and are hidden from viewers until
            regenerated.
          </AlertDescription>
        </Alert>
      )}

      {notes.insufficientContext ? (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>Limited transcript context</AlertTitle>
          <AlertDescription>
            {notes.insufficientReason || notes.summaryParagraph}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="rounded-lg bg-muted/40 p-3.5 text-sm leading-relaxed text-foreground/95 whitespace-pre-wrap">
            {notes.summaryParagraph}
          </div>

          {notes.keyConcepts.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <BookOpen className="h-3.5 w-3.5 text-primary" />
                Key Concepts
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {notes.keyConcepts.map((concept, idx) => (
                  <div
                    key={`${idx}-${concept.term}`}
                    className="rounded-lg border border-border bg-card p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">{concept.term}</span>
                      {typeof concept.timestampSeconds === "number" && (
                        <button
                          type="button"
                          onClick={() => onSeekSeconds?.(concept.timestampSeconds!)}
                          className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary tabular-nums hover:bg-primary hover:text-primary-foreground transition-colors"
                          title={`Jump to ${formatAiTimestamp(concept.timestampSeconds)}`}
                        >
                          {formatAiTimestamp(concept.timestampSeconds)}
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {concept.definition}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {notes.revisionPoints.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <ListChecks className="h-3.5 w-3.5 text-primary" />
                Revision Points
              </h3>
              <ul className="space-y-1.5 text-sm text-foreground/90">
                {notes.revisionPoints.map((point, idx) => (
                  <li key={`${idx}-${point.slice(0, 24)}`} className="flex items-start gap-2">
                    <Badge variant="outline" className="mt-0.5 h-5 shrink-0 px-1.5 text-[10px] tabular-nums">
                      {idx + 1}
                    </Badge>
                    <span className="leading-relaxed">{point}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {notes.openQuestionsOrGaps.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <HelpCircle className="h-3.5 w-3.5 text-primary" />
                Questions &amp; Follow-Ups
              </h3>
              <ul className="space-y-1 text-xs text-muted-foreground">
                {notes.openQuestionsOrGaps.map((gap, idx) => (
                  <li key={`${idx}-${gap.slice(0, 24)}`} className="leading-relaxed">
                    • {gap}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <div className="text-[11px] text-muted-foreground">
        Transcript v{artifact.transcriptVersion}
      </div>
    </div>
  );
}
