import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronDown, ChevronUp, FileText, Search, Subtitles } from "lucide-react";
import { useMemo, useState } from "react";

export interface TranscriptSegmentItem {
  cueIndex: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface VideoTranscriptSummary {
  sourceType: string;
  language: string;
  version: number;
  hasTimestamps: boolean;
  cueCount: number;
  wordCount: number;
  fullText: string;
}

export interface VideoTranscriptPanelProps {
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  exists: boolean;
  transcript: VideoTranscriptSummary | null;
  segments: TranscriptSegmentItem[];
  onSeekSeconds?: (seconds: number) => void;
}

function formatCueTimestamp(ms: number): string {
  const totalSecs = Math.max(0, Math.floor(ms / 1_000));
  const hours = Math.floor(totalSecs / 3_600);
  const minutes = Math.floor((totalSecs % 3_600) / 60);
  const seconds = totalSecs % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function getSourceBadgeLabel(sourceType: string): string {
  switch (sourceType) {
    case "creator_vtt":
      return "Creator WebVTT";
    case "creator_srt":
      return "Creator SRT";
    case "creator_text":
      return "Creator Transcript";
    case "provider_stt":
      return "Auto Transcript";
    default:
      return "Transcript";
  }
}

export function VideoTranscriptPanel({
  isLoading,
  isError,
  errorMessage,
  exists,
  transcript,
  segments,
  onSeekSeconds,
}: VideoTranscriptPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [filterText, setFilterText] = useState("");

  const filteredSegments = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter((seg) => seg.text.toLowerCase().includes(q));
  }, [segments, filterText]);

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-4">
          <Skeleton className="h-10 w-full rounded-lg" />
        </CardContent>
      </Card>
    );
  }

  if (isError) {
    return (
      <Card>
        <CardContent className="p-4 text-xs text-destructive">
          {errorMessage || "Unable to load transcript for this video."}
        </CardContent>
      </Card>
    );
  }

  if (!exists || !transcript) {
    return (
      <Card>
        <CardHeader className="py-3.5 px-5">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <FileText className="h-4 w-4 text-muted-foreground" />
              Transcript &amp; Captions
            </CardTitle>
            <Badge variant="outline" className="text-[11px]">
              Not Added
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            The creator has not uploaded captions or a transcript for this video yet.
          </p>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="py-3.5 px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              {transcript.hasTimestamps ? (
                <Subtitles className="h-4 w-4 text-primary" />
              ) : (
                <FileText className="h-4 w-4 text-primary" />
              )}
              Transcript
            </CardTitle>
            <Badge variant="secondary" className="text-[11px]">
              {getSourceBadgeLabel(transcript.sourceType)}
            </Badge>
            <Badge variant="outline" className="text-[11px]">
              {transcript.language} · {transcript.wordCount.toLocaleString()} words
            </Badge>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            className="gap-1 text-xs"
            aria-expanded={expanded}
          >
            {expanded ? "Hide" : "Show"} Transcript
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="space-y-3 border-t border-border pt-3 px-5 pb-4">
          {transcript.hasTimestamps && segments.length > 0 ? (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter transcript cues..."
                  className="h-8 pl-8 text-xs"
                />
              </div>

              {filteredSegments.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  No transcript lines match &ldquo;{filterText}&rdquo;.
                </p>
              ) : (
                <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {filteredSegments.map((seg) => {
                    const startSecs = Math.floor(seg.startMs / 1_000);
                    return (
                      <div
                        key={seg.cueIndex}
                        className="flex items-start gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
                      >
                        <button
                          type="button"
                          onClick={() => onSeekSeconds?.(startSecs)}
                          className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[11px] font-semibold text-primary tabular-nums hover:bg-primary hover:text-primary-foreground transition-colors"
                          title={`Jump to ${formatCueTimestamp(seg.startMs)}`}
                        >
                          {formatCueTimestamp(seg.startMs)}
                        </button>
                        <p className="min-w-0 flex-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
                          {seg.text}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="max-h-72 overflow-y-auto rounded-lg bg-muted/40 p-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
              {transcript.fullText}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
