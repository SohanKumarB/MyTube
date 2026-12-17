import { AiChaptersCard } from "@/components/ai/AiChaptersCard";
import { AiLearningNotesTab } from "@/components/ai/AiLearningNotesTab";
import { AiSummaryTab } from "@/components/ai/AiSummaryTab";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AI_ARTIFACT_TYPES,
  describeAiArtifactStatus,
  describeAiJobStatus,
  getAiArtifactLabel,
  sanitizeUiErrorMessage,
  type AiArtifactType,
} from "@/lib/aiArtifacts";
import { formatRelativeDate } from "@/lib/format";
import { submitSafely } from "@/lib/pagination";
import {
  canRunStudioBatchGeneration,
  checkStudioArtifactGeneration,
  decrementPendingVideoMutation,
  incrementPendingVideoMutation,
  invalidateStudioAiCaches,
  isCurrentStudioVideo,
  isVideoMutationPending,
  resolveStudioAiPollInterval,
  resolveStudioConsentState,
  type PendingVideoMutationCounts,
} from "@/lib/studioAi";
import { trpc } from "@/lib/trpc";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ListOrdered,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Subtitles,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";

export interface VideoAiStudioDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  videoPublicId: string;
  videoTitle: string;
  videoStatus: "ready" | "processing" | "blocked";
  onOpenTranscriptManager?: () => void;
}

type ProviderChoice = "auto" | "openai" | "gemini" | "manus";

export function VideoAiStudioDialog({
  open,
  onOpenChange,
  videoPublicId,
  videoTitle,
  videoStatus,
  onOpenTranscriptManager,
}: VideoAiStudioDialogProps) {
  const [, setLocation] = useLocation();
  const utils = trpc.useUtils();
  const [activeArtifactTab, setActiveArtifactTab] = useState<AiArtifactType>("summary");
  const [preferredProvider, setPreferredProvider] = useState<ProviderChoice>("auto");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AiArtifactType | "all" | null>(null);
  const [pendingCountByVideo, setPendingCountByVideo] = useState<PendingVideoMutationCounts>({});
  const [isDocumentVisible, setIsDocumentVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState !== "hidden"
  );

  const activeVideoIdRef = useRef(videoPublicId);
  activeVideoIdRef.current = videoPublicId;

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
    activeVideoIdRef.current = videoPublicId;
    setErrorMsg(null);
    setDeleteTarget(null);
    setPreferredProvider("auto");
    setActiveArtifactTab("summary");
  }, [open, videoPublicId]);

  const intelligenceQuery = trpc.ai.getVideoIntelligence.useQuery(
    { publicId: videoPublicId },
    {
      enabled: open && Boolean(videoPublicId),
      retry: false,
      refetchInterval: (query) => {
        const d = query.state.data;
        if (!d) return false;
        return resolveStudioAiPollInterval({
          open,
          isOwner: d.isOwner,
          jobs: d.jobs,
          isDocumentVisible,
        });
      },
    }
  );

  const transcriptQuery = trpc.transcript.get.useQuery(
    { publicId: videoPublicId },
    {
      enabled: open && Boolean(videoPublicId),
      retry: false,
    }
  );

  const aiStatusQuery = trpc.system.aiStatus.useQuery(undefined, {
    enabled: open,
    staleTime: 60_000,
    retry: false,
  });

  const invalidateAllForVideo = async (targetPublicId: string) => {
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

  const generateMutation = trpc.ai.generateArtifact.useMutation();
  const generateAllMutation = trpc.ai.generateAllArtifacts.useMutation();
  const deleteArtifactMutation = trpc.ai.deleteArtifact.useMutation();
  const updateConsentMutation = trpc.transcript.updateConsent.useMutation();

  const isCurrentVideoPending = isVideoMutationPending(pendingCountByVideo, videoPublicId);

  const runVideoMutation = (targetPublicId: string, task: () => Promise<void>) => {
    if (!targetPublicId || isVideoMutationPending(pendingCountByVideo, targetPublicId)) return;
    setErrorMsg(null);
    setPendingCountByVideo((prev) => incrementPendingVideoMutation(prev, targetPublicId));
    void submitSafely(async () => {
      try {
        await task();
      } finally {
        setPendingCountByVideo((prev) => decrementPendingVideoMutation(prev, targetPublicId));
      }
    });
  };

  const data = intelligenceQuery.data;
  const transcriptData = transcriptQuery.data;
  const configuredProviders = (aiStatusQuery.data?.providers ?? []).filter((p) => p.configured);
  const selectedProviderArg = preferredProvider === "auto" ? undefined : preferredProvider;

  const consentState = resolveStudioConsentState(
    data
      ? {
          isOwner: data.isOwner,
          hasTranscript: data.hasTranscript,
          consentActive: data.consentActive,
        }
      : null
  );

  const handleToggleConsent = (next: boolean) => {
    const targetPublicId = videoPublicId;
    runVideoMutation(targetPublicId, async () => {
      try {
        const res = await updateConsentMutation.mutateAsync({
          publicId: targetPublicId,
          allowExternalAi: next,
        });
        await invalidateAllForVideo(targetPublicId);
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        toast.success(
          res.allowExternalAi
            ? "External AI consent enabled."
            : "External AI consent revoked. Viewers can no longer see AI insights."
        );
      } catch (err) {
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        const msg =
          sanitizeUiErrorMessage(err instanceof Error ? err.message : null) ||
          "Could not update external AI consent.";
        setErrorMsg(msg);
      }
    });
  };

  const handleGenerateSingle = (artifactType: AiArtifactType) => {
    const targetPublicId = videoPublicId;
    runVideoMutation(targetPublicId, async () => {
      try {
        await generateMutation.mutateAsync({
          publicId: targetPublicId,
          artifactType,
          preferredProvider: selectedProviderArg,
        });
        await utils.ai.getVideoIntelligence.invalidate({ publicId: targetPublicId });
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        toast.success(`${getAiArtifactLabel(artifactType)} generation queued.`);
      } catch (err) {
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        const msg =
          sanitizeUiErrorMessage(err instanceof Error ? err.message : null) ||
          `Could not queue ${getAiArtifactLabel(artifactType)}.`;
        setErrorMsg(msg);
      }
    });
  };

  const handleGenerateAll = (forceRegenerate: boolean) => {
    const targetPublicId = videoPublicId;
    runVideoMutation(targetPublicId, async () => {
      try {
        const res = await generateAllMutation.mutateAsync({
          publicId: targetPublicId,
          preferredProvider: selectedProviderArg,
          forceRegenerate,
        });
        await utils.ai.getVideoIntelligence.invalidate({ publicId: targetPublicId });
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        if (res.queued.length > 0) {
          toast.success(
            `Queued ${res.queued.length} AI generation job${res.queued.length === 1 ? "" : "s"}.`
          );
        } else {
          toast.info("All AI artifacts are already up to date or queued.");
        }
      } catch (err) {
        await utils.ai.getVideoIntelligence.invalidate({ publicId: targetPublicId });
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        const msg =
          sanitizeUiErrorMessage(err instanceof Error ? err.message : null) ||
          "Could not start batch AI generation.";
        setErrorMsg(msg);
      }
    });
  };

  const handleConfirmDelete = () => {
    const targetPublicId = videoPublicId;
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!targetPublicId || !target) return;
    runVideoMutation(targetPublicId, async () => {
      try {
        const res = await deleteArtifactMutation.mutateAsync({
          publicId: targetPublicId,
          ...(target === "all" ? {} : { artifactType: target }),
        });
        await invalidateAllForVideo(targetPublicId);
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        toast.success(
          res.deletedCount > 0
            ? `Deleted ${res.deletedCount} AI artifact${res.deletedCount === 1 ? "" : "s"}.`
            : "No matching AI artifacts to delete."
        );
      } catch (err) {
        if (!isCurrentStudioVideo(activeVideoIdRef.current, targetPublicId)) return;
        const msg =
          sanitizeUiErrorMessage(err instanceof Error ? err.message : null) ||
          "Could not delete AI artifact.";
        setErrorMsg(msg);
      }
    });
  };

  const handleJumpToWatchTimestamp = (seconds: number) => {
    onOpenChange(false);
    setLocation(`/watch/${videoPublicId}?t=${Math.max(0, Math.floor(seconds))}`);
  };

  const findArtifact = (type: AiArtifactType) =>
    data?.artifacts.find((item) => item.artifactType === type) ?? null;
  const latestJobByType = (type: AiArtifactType) =>
    data?.isOwner ? (data.jobs.find((job) => job.artifactType === type) ?? null) : null;

  const batchMissingCheck = data
    ? canRunStudioBatchGeneration({
        videoStatus,
        hasTranscript: data.hasTranscript,
        hasTimestamps: data.hasTimestamps,
        consentActive: data.consentActive,
        isOwner: data.isOwner,
        aiConfigured: data.aiConfigured,
        artifacts: data.artifacts,
        jobs: data.isOwner ? data.jobs : [],
        forceRegenerate: false,
        isMutationPending: isCurrentVideoPending,
      })
    : { allowed: false, reason: null };

  const batchRegenCheck = data
    ? canRunStudioBatchGeneration({
        videoStatus,
        hasTranscript: data.hasTranscript,
        hasTimestamps: data.hasTimestamps,
        consentActive: data.consentActive,
        isOwner: data.isOwner,
        aiConfigured: data.aiConfigured,
        artifacts: data.artifacts,
        jobs: data.isOwner ? data.jobs : [],
        forceRegenerate: true,
        isMutationPending: isCurrentVideoPending,
      })
    : { allowed: false, reason: null };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary" />
              AI Video Intelligence Studio
            </DialogTitle>
            <DialogDescription className="line-clamp-1">{videoTitle}</DialogDescription>
          </DialogHeader>

          {intelligenceQuery.isLoading ? (
            <div className="space-y-3 py-2">
              <Skeleton className="h-20 w-full rounded-lg" />
              <Skeleton className="h-48 w-full rounded-lg" />
            </div>
          ) : intelligenceQuery.isError ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {sanitizeUiErrorMessage(intelligenceQuery.error?.message) ||
                    "Unable to load Studio AI intelligence."}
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
          ) : !data ? null : (
            <div className="space-y-4">
              {videoStatus === "blocked" && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>Video blocked by moderation</AlertTitle>
                  <AlertDescription>
                    Blocked videos cannot generate or modify AI insights.
                  </AlertDescription>
                </Alert>
              )}

              {videoStatus === "processing" && (
                <Alert>
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>Video processing in progress</AlertTitle>
                  <AlertDescription>
                    AI generation becomes available once video processing finishes.
                  </AlertDescription>
                </Alert>
              )}

              {/* Transcript & Consent Control Card */}
              <div className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Transcript &amp; External AI Consent
                      </span>
                      {data.hasTranscript ? (
                        <Badge variant="secondary" className="text-[11px]">
                          Transcript v{data.currentTranscriptVersion ?? "?"} ·{" "}
                          {data.hasTimestamps ? "Timed cues" : "Plain text"}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[11px]">
                          No Transcript
                        </Badge>
                      )}
                      {consentState === "consented" ? (
                        <Badge variant="default" className="gap-1 text-[11px]">
                          <CheckCircle2 className="h-3 w-3" />
                          Consent Active
                        </Badge>
                      ) : data.hasTranscript ? (
                        <Badge variant="outline" className="text-[11px]">
                          Consent Required
                        </Badge>
                      ) : null}
                    </div>
                    {transcriptData?.transcript?.externalAiConsentAt && (
                      <p className="text-[11px] text-muted-foreground">
                        Recorded {formatRelativeDate(transcriptData.transcript.externalAiConsentAt)} ·
                        Disclosure {transcriptData.disclosureVersion} · Purpose:{" "}
                        {transcriptData.consentPurpose}
                      </p>
                    )}
                  </div>

                  {onOpenTranscriptManager && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={videoStatus === "blocked"}
                      onClick={onOpenTranscriptManager}
                      className="gap-1.5 text-xs"
                    >
                      <Subtitles className="h-3.5 w-3.5" />
                      {data.hasTranscript ? "Manage Transcript" : "Add Transcript"}
                    </Button>
                  )}
                </div>

                {data.hasTranscript && data.isOwner && (
                  <div className="flex items-start justify-between gap-3 border-t border-border pt-3">
                    <div className="space-y-0.5">
                      <Label
                        htmlFor={`studio-ai-consent-${videoPublicId}`}
                        className="flex items-center gap-1.5 text-xs font-medium"
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                        Allow External AI Processing ({transcriptData?.disclosureVersion ?? "v1"})
                      </Label>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Required before generating summaries, chapters, or notes. Revoking consent
                        cancels active AI jobs and hides existing artifacts from viewers.
                      </p>
                    </div>
                    <Switch
                      id={`studio-ai-consent-${videoPublicId}`}
                      checked={data.consentActive === true}
                      disabled={isCurrentVideoPending || videoStatus === "blocked"}
                      onCheckedChange={handleToggleConsent}
                    />
                  </div>
                )}
              </div>

              {/* Provider & Batch Controls */}
              <div className="flex flex-col gap-3 rounded-lg border border-border p-3.5 sm:flex-row sm:items-end sm:justify-between">
                <div className="space-y-1.5 min-w-[200px]">
                  <Label htmlFor={`studio-ai-provider-${videoPublicId}`} className="text-xs">
                    AI Provider
                  </Label>
                  <Select
                    value={preferredProvider}
                    onValueChange={(v) => setPreferredProvider(v as ProviderChoice)}
                    disabled={isCurrentVideoPending}
                  >
                    <SelectTrigger id={`studio-ai-provider-${videoPublicId}`} className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">
                        Auto ({aiStatusQuery.data?.activeProvider ?? "Default Priority"})
                      </SelectItem>
                      {configuredProviders.map((provider) => (
                        <SelectItem key={provider.id} value={provider.id}>
                          {provider.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {!data.aiConfigured && (
                    <p className="text-[11px] text-muted-foreground">
                      No external AI provider configured. Existing artifacts can still be viewed or
                      deleted.
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!batchMissingCheck.allowed}
                    title={batchMissingCheck.reason ?? undefined}
                    onClick={() => handleGenerateAll(false)}
                    className="gap-1.5 text-xs"
                  >
                    {isCurrentVideoPending &&
                    generateAllMutation.isPending &&
                    generateAllMutation.variables?.publicId === videoPublicId ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    Generate Missing
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!batchRegenCheck.allowed}
                    title={batchRegenCheck.reason ?? undefined}
                    onClick={() => handleGenerateAll(true)}
                    className="gap-1.5 text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Regenerate All
                  </Button>
                  {data.artifacts.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isCurrentVideoPending || videoStatus === "blocked"}
                      onClick={() => setDeleteTarget("all")}
                      className="gap-1.5 text-xs text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete All
                    </Button>
                  )}
                </div>
              </div>

              {errorMsg && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{errorMsg}</AlertDescription>
                </Alert>
              )}

              {/* Per-Artifact Management & Preview Tabs */}
              <Tabs
                value={activeArtifactTab}
                onValueChange={(v) => setActiveArtifactTab(v as AiArtifactType)}
              >
                <TabsList className="grid w-full grid-cols-3 h-auto">
                  <TabsTrigger value="summary" className="gap-1.5 py-1.5 text-xs">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Summary</span>
                  </TabsTrigger>
                  <TabsTrigger value="chapters" className="gap-1.5 py-1.5 text-xs">
                    <ListOrdered className="h-3.5 w-3.5" />
                    <span>Chapters</span>
                  </TabsTrigger>
                  <TabsTrigger value="learning_notes" className="gap-1.5 py-1.5 text-xs">
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>Learning Notes</span>
                  </TabsTrigger>
                </TabsList>

                {AI_ARTIFACT_TYPES.map((type) => {
                  const artifact = findArtifact(type);
                  const latestJob = latestJobByType(type);
                  const artStatus = artifact
                    ? describeAiArtifactStatus(artifact.status, {
                        isStale: artifact.isStale,
                        publiclyVisible: artifact.publiclyVisible,
                      })
                    : null;
                  const jobStatus = latestJob
                    ? describeAiJobStatus(latestJob.status, latestJob.errorMessage)
                    : null;
                  const genCheck = checkStudioArtifactGeneration({
                    videoStatus,
                    hasTranscript: data.hasTranscript,
                    hasTimestamps: data.hasTimestamps,
                    consentActive: data.consentActive,
                    isOwner: data.isOwner,
                    aiConfigured: data.aiConfigured,
                    artifactType: type,
                    jobs: data.isOwner ? data.jobs : [],
                    isMutationPending: isCurrentVideoPending,
                  });

                  return (
                    <TabsContent key={type} value={type} className="mt-3 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3.5 py-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold">{getAiArtifactLabel(type)}</span>
                          {artStatus ? (
                            <Badge
                              variant={
                                artStatus.tone === "success"
                                  ? "default"
                                  : artStatus.tone === "warning"
                                    ? "secondary"
                                    : "outline"
                              }
                              title={artStatus.description}
                              className="text-[11px]"
                            >
                              {artStatus.label}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[11px]">
                              Not Generated
                            </Badge>
                          )}
                          {jobStatus && (
                            <Badge
                              variant={
                                jobStatus.tone === "danger"
                                  ? "destructive"
                                  : jobStatus.isActive
                                    ? "default"
                                    : "secondary"
                              }
                              className="gap-1 text-[11px]"
                            >
                              {jobStatus.isActive && (
                                <LoaderCircle className="h-3 w-3 animate-spin" />
                              )}
                              Job: {jobStatus.label}
                            </Badge>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={!genCheck.allowed}
                            title={genCheck.reason ?? undefined}
                            onClick={() => handleGenerateSingle(type)}
                            className="h-7 gap-1 text-xs"
                          >
                            <RefreshCw className="h-3 w-3" />
                            {artifact ? "Regenerate" : "Generate"}
                          </Button>
                          {artifact && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={isCurrentVideoPending || videoStatus === "blocked"}
                              onClick={() => setDeleteTarget(type)}
                              className="h-7 gap-1 text-xs text-destructive hover:text-destructive"
                            >
                              <Trash2 className="h-3 w-3" />
                              Delete
                            </Button>
                          )}
                        </div>
                      </div>

                      {jobStatus && (latestJob?.status === "failed" || latestJob?.status === "cancelled") && (
                        <Alert variant={latestJob.status === "failed" ? "destructive" : "default"}>
                          <AlertCircle className="h-4 w-4" />
                          <AlertDescription>{jobStatus.description}</AlertDescription>
                        </Alert>
                      )}

                      {type === "summary" && (
                        <AiSummaryTab
                          artifact={artifact}
                          hasTranscript={data.hasTranscript}
                          isOwner={data.isOwner}
                          activeJobStatus={latestJob?.status ?? null}
                        />
                      )}
                      {type === "chapters" && (
                        <AiChaptersCard
                          embedded
                          artifact={artifact}
                          hasTranscript={data.hasTranscript}
                          hasTimestamps={data.hasTimestamps}
                          isOwner={data.isOwner}
                          activeJobStatus={latestJob?.status ?? null}
                          onSeekSeconds={handleJumpToWatchTimestamp}
                        />
                      )}
                      {type === "learning_notes" && (
                        <AiLearningNotesTab
                          artifact={artifact}
                          hasTranscript={data.hasTranscript}
                          isOwner={data.isOwner}
                          activeJobStatus={latestJob?.status ?? null}
                          onSeekSeconds={handleJumpToWatchTimestamp}
                        />
                      )}
                    </TabsContent>
                  );
                })}
              </Tabs>

              {/* Recent Owner Job History (no fake cancel button) */}
              {data.isOwner && data.jobs.length > 0 && (
                <div className="space-y-2 border-t border-border pt-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Recent AI Jobs
                  </h3>
                  <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                    {data.jobs.map((job) => {
                      const info = describeAiJobStatus(job.status, job.errorMessage);
                      return (
                        <div
                          key={job.publicId}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-foreground">
                              {getAiArtifactLabel(job.artifactType)}
                            </span>
                            <Badge
                              variant={
                                info.tone === "danger"
                                  ? "destructive"
                                  : info.isActive
                                    ? "default"
                                    : "outline"
                              }
                              className="gap-1 text-[10px]"
                            >
                              {info.isActive && <LoaderCircle className="h-2.5 w-2.5 animate-spin" />}
                              {info.label}
                            </Badge>
                            <span className="text-[11px] text-muted-foreground">
                              v{job.transcriptVersion}
                              {job.provider ? ` · ${job.provider}` : ""}
                            </span>
                          </div>
                          <span className="text-[11px] text-muted-foreground">
                            {formatRelativeDate(job.updatedAt)}
                          </span>
                          {(job.status === "failed" || job.status === "cancelled") && (
                            <p className="w-full text-[11px] text-muted-foreground">
                              {info.description}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(nextOpen) => !nextOpen && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget === "all"
                ? "Delete all AI artifacts?"
                : `Delete ${deleteTarget ? getAiArtifactLabel(deleteTarget) : "AI artifact"}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              This removes the generated AI output from &ldquo;{videoTitle}&rdquo;. Your transcript
              remains intact and you can regenerate artifacts later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleConfirmDelete}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
