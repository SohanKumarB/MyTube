import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatAiTimestamp, parseChaptersPayload } from "@/lib/aiArtifacts";
import { findActiveChapterIndex } from "@/lib/watchIntelligence";
import { cn } from "@/lib/utils";
import { AlertCircle, Info, ListOrdered, Play } from "lucide-react";

export interface AiChaptersCardProps {
  artifact?: {
    status: string;
    provider: string | null;
    model: string | null;
    transcriptVersion: number;
    payload: unknown;
    isStale?: boolean;
  } | null;
  hasTranscript: boolean;
  hasTimestamps: boolean;
  isOwner: boolean;
  activeJobStatus?: string | null;
  currentSeconds?: number;
  onSeekSeconds?: (seconds: number) => void;
  embedded?: boolean;
}

export function AiChaptersCard({
  artifact,
  hasTranscript,
  hasTimestamps,
  isOwner,
  activeJobStatus,
  currentSeconds = -1,
  onSeekSeconds,
  embedded = false,
}: AiChaptersCardProps) {
  const renderBody = () => {
    if (!artifact) {
      return (
        <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground space-y-1">
          <p className="font-medium text-foreground">No AI chapters available</p>
          <p>
            {activeJobStatus === "queued" || activeJobStatus === "processing"
              ? "Chapters are currently being generated."
              : !hasTranscript
                ? "Chapters require a timestamped .vtt or .srt transcript."
                : !hasTimestamps
                  ? "Automatic chapters require timed caption cues (.vtt or .srt)."
                  : isOwner
                    ? "Generate chapters from Creator Studio once external AI consent is enabled."
                    : "The creator has not published AI chapters for this video yet."}
          </p>
        </div>
      );
    }

    const parsed = parseChaptersPayload(artifact.payload);
    if (!parsed.ok) {
      return (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Invalid chapters format</AlertTitle>
          <AlertDescription>
            Chapter metadata could not be validated safely.
          </AlertDescription>
        </Alert>
      );
    }

    const payload = parsed.data;
    if (payload.skippedNoTimestamps) {
      return (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>Chapters unavailable without timestamps</AlertTitle>
          <AlertDescription>
            {payload.skipReason ||
              "Automatic chapters require a timestamped .vtt or .srt caption file."}
          </AlertDescription>
        </Alert>
      );
    }

    if (payload.chapters.length === 0) {
      return (
        <p className="text-xs text-muted-foreground">
          No distinct chapters were identified for this transcript.
        </p>
      );
    }

    const activeIndex = findActiveChapterIndex(payload.chapters, currentSeconds);

    return (
      <div className="space-y-3">
        {isOwner && artifact.isStale && (
          <Alert>
            <Info className="h-4 w-4" />
            <AlertTitle>Outdated chapters</AlertTitle>
            <AlertDescription>
              Chapters belong to an older transcript version and are hidden from viewers until
              regenerated.
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-1.5" role="list" aria-label="Video chapters">
          {payload.chapters.map((chapter, idx) => {
            const isActive = idx === activeIndex;
            const label = formatAiTimestamp(chapter.startSeconds);
            return (
              <button
                key={`${idx}-${chapter.startSeconds}-${chapter.title}`}
                type="button"
                role="listitem"
                aria-current={isActive ? "true" : undefined}
                onClick={() => onSeekSeconds?.(chapter.startSeconds)}
                className={cn(
                  "flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isActive
                    ? "border-primary/40 bg-primary/10"
                    : "border-transparent bg-muted/40 hover:border-border hover:bg-muted/70"
                )}
                title={`Jump to ${label} — ${chapter.title}`}
              >
                <Badge
                  variant={isActive ? "default" : "secondary"}
                  className="mt-0.5 shrink-0 gap-1 font-mono text-[11px] tabular-nums"
                >
                  <Play className="h-2.5 w-2.5" />
                  {label}
                </Badge>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-sm font-medium text-foreground leading-snug">
                    {chapter.title}
                  </div>
                  {chapter.summary && (
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {chapter.summary}
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        <div className="text-[11px] text-muted-foreground">
          {payload.chapters.length} chapter{payload.chapters.length === 1 ? "" : "s"} · Transcript v
          {artifact.transcriptVersion}
        </div>
      </div>
    );
  };

  if (embedded) {
    return renderBody();
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <ListOrdered className="h-4 w-4 text-primary" />
          Chapters
        </CardTitle>
      </CardHeader>
      <CardContent>{renderBody()}</CardContent>
    </Card>
  );
}
