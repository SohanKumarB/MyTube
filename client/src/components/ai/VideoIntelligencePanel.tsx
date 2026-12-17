import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  describeAiJobStatus,
  getAiArtifactLabel,
  sanitizeUiErrorMessage,
  type AiArtifactType,
} from "@/lib/aiArtifacts";
import {
  invalidateWatchAiCaches,
  pickDefaultIntelligenceTab,
  resolveWatchAiPollInterval,
  type WatchIntelligenceTab,
} from "@/lib/watchIntelligence";
import { trpc } from "@/lib/trpc";
import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  LayoutDashboard,
  ListOrdered,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { AiChaptersCard } from "./AiChaptersCard";
import { AiLearningNotesTab } from "./AiLearningNotesTab";
import { AiSummaryTab } from "./AiSummaryTab";
import { AskVideoAiPanel } from "./AskVideoAiPanel";

export interface VideoIntelligencePanelProps {
  videoPublicId: string;
  videoStatus: string;
  videoLoaded: boolean;
  isAuthenticated: boolean;
  currentSeconds: number;
  onSeekSeconds: (seconds: number) => void;
}

export function VideoIntelligencePanel({
  videoPublicId,
  videoStatus,
  videoLoaded,
  isAuthenticated,
  currentSeconds,
  onSeekSeconds,
}: VideoIntelligencePanelProps) {
  const utils = trpc.useUtils();
  const [expanded, setExpanded] = useState(true);
  const [activeTab, setActiveTab] = useState<WatchIntelligenceTab>("summary");
  const [tabInitializedForVideo, setTabInitializedForVideo] = useState<string | null>(null);
  const [isDocumentVisible, setIsDocumentVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState !== "hidden"
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      setIsDocumentVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    setTabInitializedForVideo(null);
  }, [videoPublicId]);

  const intelligenceQuery = trpc.ai.getVideoIntelligence.useQuery(
    { publicId: videoPublicId },
    {
      enabled: Boolean(videoPublicId) && videoLoaded,
      staleTime: 15_000,
      retry: false,
      refetchInterval: (query) => {
        const data = query.state.data;
        if (!data) return false;
        return resolveWatchAiPollInterval({
          isOwner: data.isOwner,
          jobs: data.jobs,
          isPanelActive: expanded,
          isDocumentVisible,
        });
      },
    }
  );

  const data = intelligenceQuery.data;

  useEffect(() => {
    if (!data || tabInitializedForVideo === data.videoPublicId) return;
    setTabInitializedForVideo(data.videoPublicId);
    setActiveTab(
      pickDefaultIntelligenceTab({
        availableArtifactTypes: data.artifacts.map((a) => a.artifactType),
        hasTranscript: data.hasTranscript,
        isAuthenticated,
        askAiEnabled: data.askAiEnabled,
      })
    );
  }, [data, isAuthenticated, tabInitializedForVideo]);

  const handleRefreshCaches = async () => {
    await invalidateWatchAiCaches(
      {
        invalidateTranscript: (input) => utils.transcript.get.invalidate(input),
        invalidateIntelligence: (input) => utils.ai.getVideoIntelligence.invalidate(input),
        invalidateVideoTranscriptSearch: (input) => utils.ai.searchVideoTranscript.invalidate(input),
      },
      videoPublicId
    );
  };

  if (!videoLoaded || intelligenceQuery.isLoading) {
    return (
      <Card>
        <CardContent className="p-4 space-y-3">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-24 w-full rounded-lg" />
        </CardContent>
      </Card>
    );
  }

  if (intelligenceQuery.isError) {
    return (
      <Card>
        <CardContent className="p-4">
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {sanitizeUiErrorMessage(intelligenceQuery.error?.message) ||
                  "Unable to load AI insights."}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void intelligenceQuery.refetch()}
                className="gap-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
    );
  }

  if (!data) {
    return null;
  }

  const findArtifact = (type: AiArtifactType) =>
    data.artifacts.find((item) => item.artifactType === type) ?? null;

  const summaryArtifact = findArtifact("summary");
  const chaptersArtifact = findArtifact("chapters");
  const notesArtifact = findArtifact("learning_notes");

  // Only inspect owner job state when the server verified data.isOwner === true.
  const ownerJobs = data.isOwner ? data.jobs : [];
  const latestJobByType = (type: AiArtifactType) =>
    ownerJobs.find((job) => job.artifactType === type) ?? null;
  const activeOwnerJobs = ownerJobs.filter(
    (job) => job.status === "queued" || job.status === "processing"
  );
  const failedOwnerJob =
    activeOwnerJobs.length === 0
      ? ownerJobs.find((job) => job.status === "failed") ?? null
      : null;

  const hasAnyViewerContent =
    data.artifacts.length > 0 || data.hasTranscript || data.isOwner;

  if (!hasAnyViewerContent) {
    return (
      <Card>
        <CardHeader className="py-3.5 px-5">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <Sparkles className="h-4 w-4 text-muted-foreground" />
              AI Insights
            </CardTitle>
            <Badge variant="outline" className="text-[11px]">
              Unavailable
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            AI summary, chapters, learning notes, and Q&amp;A become available once the creator
            adds a transcript and publishes AI insights.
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
              <Sparkles className="h-4 w-4 text-primary" />
              AI Video Intelligence
            </CardTitle>
            {data.artifacts.length > 0 && (
              <Badge variant="secondary" className="text-[11px]">
                {data.artifacts.length} Ready
              </Badge>
            )}
            {data.isOwner && activeOwnerJobs.length > 0 && (
              <Badge variant="default" className="gap-1 text-[11px]">
                <LoaderCircle className="h-3 w-3 animate-spin" />
                Generating ({activeOwnerJobs.length})
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2">
            {data.isOwner && (
              <Button asChild variant="outline" size="sm" className="h-7 gap-1 text-xs">
                <Link href="/studio">
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  Manage in Studio
                </Link>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setExpanded((prev) => !prev)}
              className="gap-1 text-xs"
              aria-expanded={expanded}
            >
              {expanded ? "Hide" : "Show"}
              {expanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </Button>
          </div>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="space-y-4 border-t border-border px-5 pt-4 pb-5">
          {data.isOwner && activeOwnerJobs.length > 0 && (
            <div
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs"
            >
              <span className="flex items-center gap-2 text-foreground">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin text-primary" />
                Generating{" "}
                {activeOwnerJobs.map((j) => getAiArtifactLabel(j.artifactType)).join(", ")}...
              </span>
              <span className="text-muted-foreground">Auto-updating</span>
            </div>
          )}

          {data.isOwner && failedOwnerJob && !findArtifact(failedOwnerJob.artifactType) && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                Latest {getAiArtifactLabel(failedOwnerJob.artifactType)} job failed:{" "}
                {describeAiJobStatus(failedOwnerJob.status, failedOwnerJob.errorMessage).description}
              </AlertDescription>
            </Alert>
          )}

          <Tabs
            value={activeTab}
            onValueChange={(val) => setActiveTab(val as WatchIntelligenceTab)}
          >
            <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4 h-auto">
              <TabsTrigger value="summary" className="gap-1.5 py-1.5 text-xs">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Summary</span>
              </TabsTrigger>
              <TabsTrigger value="chapters" className="gap-1.5 py-1.5 text-xs">
                <ListOrdered className="h-3.5 w-3.5" />
                <span>Chapters</span>
              </TabsTrigger>
              <TabsTrigger value="notes" className="gap-1.5 py-1.5 text-xs">
                <BookOpen className="h-3.5 w-3.5" />
                <span>Notes</span>
              </TabsTrigger>
              <TabsTrigger value="ask" className="gap-1.5 py-1.5 text-xs">
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Ask AI</span>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="summary" className="mt-4">
              <AiSummaryTab
                artifact={summaryArtifact}
                hasTranscript={data.hasTranscript}
                isOwner={data.isOwner}
                activeJobStatus={latestJobByType("summary")?.status ?? null}
              />
            </TabsContent>

            <TabsContent value="chapters" className="mt-4">
              <AiChaptersCard
                embedded
                artifact={chaptersArtifact}
                hasTranscript={data.hasTranscript}
                hasTimestamps={data.hasTimestamps}
                isOwner={data.isOwner}
                activeJobStatus={latestJobByType("chapters")?.status ?? null}
                currentSeconds={currentSeconds}
                onSeekSeconds={onSeekSeconds}
              />
            </TabsContent>

            <TabsContent value="notes" className="mt-4">
              <AiLearningNotesTab
                artifact={notesArtifact}
                hasTranscript={data.hasTranscript}
                isOwner={data.isOwner}
                activeJobStatus={latestJobByType("learning_notes")?.status ?? null}
                onSeekSeconds={onSeekSeconds}
              />
            </TabsContent>

            <TabsContent value="ask" className="mt-4">
              <AskVideoAiPanel
                videoPublicId={videoPublicId}
                videoStatus={videoStatus}
                hasTranscript={data.hasTranscript}
                aiConfigured={data.aiConfigured}
                askAiEnabled={data.askAiEnabled}
                isOwner={data.isOwner}
                currentTranscriptVersion={data.currentTranscriptVersion}
                isAuthenticated={isAuthenticated}
                onSeekSeconds={onSeekSeconds}
                onConflictRefresh={handleRefreshCaches}
              />
            </TabsContent>
          </Tabs>
        </CardContent>
      )}
    </Card>
  );
}
