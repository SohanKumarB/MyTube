import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { parseSummaryPayload } from "@/lib/aiArtifacts";
import { AlertCircle, CheckCircle2, Info, Sparkles } from "lucide-react";

export interface AiSummaryTabProps {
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
}

export function AiSummaryTab({
  artifact,
  hasTranscript,
  isOwner,
  activeJobStatus,
}: AiSummaryTabProps) {
  if (!artifact) {
    return (
      <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground space-y-1">
        <p className="font-medium text-foreground">AI summary not available</p>
        <p>
          {activeJobStatus === "queued" || activeJobStatus === "processing"
            ? "An AI summary is currently being generated for this video."
            : !hasTranscript
              ? "Add or wait for a transcript before an AI summary can be generated."
              : isOwner
                ? "Generate a summary from Creator Studio once external AI consent is enabled."
                : "The creator has not published an AI summary for this video yet."}
        </p>
      </div>
    );
  }

  const parsed = parseSummaryPayload(artifact.payload);
  if (!parsed.ok) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>Invalid summary format</AlertTitle>
        <AlertDescription>
          This AI summary payload could not be displayed safely.
        </AlertDescription>
      </Alert>
    );
  }

  const summary = parsed.data;

  return (
    <div className="space-y-4">
      {isOwner && artifact.isStale && (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>Outdated summary</AlertTitle>
          <AlertDescription>
            This summary belongs to an older transcript version and is hidden from viewers until
            regenerated.
          </AlertDescription>
        </Alert>
      )}

      {summary.insufficientContext ? (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>Limited transcript context</AlertTitle>
          <AlertDescription>
            {summary.insufficientReason || summary.overview}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="rounded-lg bg-muted/40 p-3.5 text-sm leading-relaxed text-foreground/95 whitespace-pre-wrap">
            {summary.overview}
          </div>

          {summary.keyTakeaways.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                Key Takeaways
              </h3>
              <ul className="space-y-1.5 text-sm text-foreground/90">
                {summary.keyTakeaways.map((item, idx) => (
                  <li key={`${idx}-${item.slice(0, 24)}`} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                    <span className="leading-relaxed">{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {summary.keyConcepts.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                Key Topics
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {summary.keyConcepts.map((concept, idx) => (
                  <Badge key={`${idx}-${concept}`} variant="secondary" className="text-xs">
                    {concept}
                  </Badge>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span>Generated from transcript v{artifact.transcriptVersion}</span>
        {artifact.provider && (
          <>
            <span>·</span>
            <span>{artifact.provider}</span>
          </>
        )}
        {artifact.model && (
          <>
            <span>·</span>
            <span>{artifact.model}</span>
          </>
        )}
      </div>
    </div>
  );
}
