import { useAuth } from "@/_core/hooks/useAuth";
import {
  ModerationActionDialog,
  type ModerationActionKind,
} from "@/components/admin/ModerationActionDialog";
import { ModerationHistory } from "@/components/admin/ModerationHistory";
import {
  REPORT_CATEGORY_LABELS,
  REPORT_STATUS_META,
} from "@/components/admin/moderationLabels";
import { EmptyState } from "@/components/common/EmptyState";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { formatRelativeDate } from "@/lib/format";
import { submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Eye,
  Film,
  Hand,
  LoaderCircle,
  RotateCcw,
  Shield,
  Trash2,
  UserCheck,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

interface ReportDetailsProps {
  reportPublicId: string | null;
  onQueueMutated?: () => void;
}

export function ReportDetails({ reportPublicId, onQueueMutated }: ReportDetailsProps) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const [resolutionNote, setResolutionNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [actionDialog, setActionDialog] = useState<ModerationActionKind | null>(null);

  useEffect(() => {
    setResolutionNote("");
    setNoteError(null);
  }, [reportPublicId]);

  const detailQuery = trpc.report.adminGetById.useQuery(
    { reportPublicId: reportPublicId ?? "" },
    { enabled: Boolean(reportPublicId), retry: false }
  );

  const videoPublicId = detailQuery.data?.videoPublicId ?? "";

  const targetQuery = trpc.admin.getVideoModerationTarget.useQuery(
    { videoPublicId },
    { enabled: Boolean(videoPublicId), retry: false }
  );

  const invalidateModerationViews = async () => {
    onQueueMutated?.();
    await Promise.all([
      utils.admin.getModerationOverview.invalidate(),
      utils.admin.searchReports.invalidate(),
      reportPublicId
        ? utils.report.adminGetById.invalidate({ reportPublicId })
        : Promise.resolve(),
      videoPublicId
        ? utils.admin.getVideoModerationTarget.invalidate({ videoPublicId })
        : Promise.resolve(),
      videoPublicId
        ? utils.admin.getVideoModerationHistory.invalidate({ videoPublicId })
        : Promise.resolve(),
    ]);
  };

  const handleReportMutationError = async (err: {
    message?: string;
    data?: { code?: string } | null;
  }) => {
    toast.error(err.message || "Moderation update failed.");
    if (err.data?.code === "CONFLICT") {
      await invalidateModerationViews();
    }
  };

  const claimMutation = trpc.report.adminClaim.useMutation({
    onSuccess: async () => {
      await invalidateModerationViews();
      toast.success("Report claimed for review.");
    },
    onError: (err) => {
      void handleReportMutationError(err);
    },
  });

  const updateStatusMutation = trpc.report.adminUpdateStatus.useMutation({
    onSuccess: async (_res, vars) => {
      setResolutionNote("");
      setNoteError(null);
      await invalidateModerationViews();
      toast.success(
        vars.status === "resolved" ? "Report marked as resolved." : "Report dismissed."
      );
    },
    onError: (err) => {
      void handleReportMutationError(err);
    },
  });

  if (!reportPublicId) {
    return (
      <Card>
        <CardContent className="py-12">
          <EmptyState
            icon={Shield}
            title="Select a report to inspect"
            description="Choose a report from the queue to review submission details, audit history, and deliberate moderation actions."
          />
        </CardContent>
      </Card>
    );
  }

  if (detailQuery.isLoading) {
    return (
      <Card>
        <CardContent className="space-y-4 p-6">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-20 w-full rounded-lg" />
          <Skeleton className="h-36 w-full rounded-lg" />
        </CardContent>
      </Card>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <EmptyState
        icon={AlertCircle}
        title="Could not load report details"
        description={detailQuery.error?.message || "Please try again."}
        primaryAction={{ label: "Retry", onClick: () => void detailQuery.refetch() }}
      />
    );
  }

  const detail = detailQuery.data;
  const target = targetQuery.data;
  const statusMeta = REPORT_STATUS_META[detail.status];
  const isAssignedToCurrent =
    Boolean(user?.id) && detail.assignedModerator?.userId === user?.id;
  const isAssignedToOther =
    Boolean(detail.assignedModerator) && detail.assignedModerator?.userId !== user?.id;
  const isMutating = claimMutation.isPending || updateStatusMutation.isPending;

  const handleDecision = (decision: "resolved" | "dismissed") => {
    if (isMutating) return;
    const trimmed = resolutionNote.trim();
    if (trimmed.length < 3 || trimmed.length > 1000) {
      setNoteError("Resolution note must be between 3 and 1000 characters.");
      return;
    }
    setNoteError(null);
    void submitSafely(() =>
      updateStatusMutation.mutateAsync({
        reportPublicId: detail.publicId,
        status: decision,
        resolutionNote: trimmed,
      })
    );
  };

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
            <Badge variant="outline">
              {REPORT_CATEGORY_LABELS[detail.category] ?? detail.category}
            </Badge>
            <span className="text-xs text-muted-foreground">
              ID: <code>{detail.publicId}</code>
            </span>
          </div>
          <span className="text-xs text-muted-foreground">
            Submitted {formatRelativeDate(detail.createdAt)}
          </span>
        </div>

        <div>
          <CardTitle className="text-lg">{detail.videoTitleSnapshot}</CardTitle>
          <CardDescription className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span>
              Video ID: <code>{detail.videoPublicId}</code>
            </span>
            <span>
              Reporter:{" "}
              {detail.reporter
                ? `${detail.reporter.name || "Viewer"}${
                    detail.reporter.channelHandle ? ` (@${detail.reporter.channelHandle})` : ""
                  }`
                : "Deleted account"}
            </span>
            <span>
              Owner:{" "}
              {target?.owner
                ? `${target.owner.channelDisplayName || target.owner.name || "Creator"}${
                    target.owner.channelHandle ? ` (@${target.owner.channelHandle})` : ""
                  }`
                : "Unavailable"}
            </span>
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {/* Reporter description */}
        <div className="space-y-1.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Reporter Description
          </div>
          <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm whitespace-pre-wrap break-words">
            {detail.description ? (
              detail.description
            ) : (
              <span className="italic text-muted-foreground">No additional details provided.</span>
            )}
          </div>
        </div>

        {/* Assignment & Current Video State */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-border p-3 text-xs space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-muted-foreground">
              <UserCheck className="h-3.5 w-3.5" />
              Assignment
            </div>
            <div className="text-sm font-medium text-foreground">
              {detail.assignedModerator?.name || "Unassigned"}
            </div>
            {detail.reviewedAt && (
              <div className="text-muted-foreground">
                Review started {formatRelativeDate(detail.reviewedAt)}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-border p-3 text-xs space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-muted-foreground">
              <Film className="h-3.5 w-3.5" />
              Current Video State
            </div>
            {!detail.video || (target && !target.videoExists) ? (
              <div className="flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400">
                <Trash2 className="h-3.5 w-3.5" />
                Deleted by uploader (snapshot preserved)
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Badge
                  variant={detail.video.status === "blocked" ? "destructive" : "secondary"}
                  className="capitalize"
                >
                  Status: {target?.status ?? detail.video.status}
                </Badge>
                <Badge variant="outline" className="capitalize">
                  Visibility: {target?.visibility ?? detail.video.visibility}
                </Badge>
                {target && (
                  <span className="text-muted-foreground">
                    {target.reportCounts.total} total report
                    {target.reportCounts.total === 1 ? "" : "s"}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <Separator />

        {/* Report Workflow Section */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Report Decision Workflow</h3>
            <span className="text-[11px] text-muted-foreground">
              Resolving or dismissing does not alter video status automatically.
            </span>
          </div>

          {detail.status === "pending" && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
              <p className="text-xs text-muted-foreground">
                Claim this pending report to assign it to yourself and begin review.
              </p>
              <Button
                type="button"
                size="sm"
                disabled={isMutating}
                onClick={() =>
                  void submitSafely(() =>
                    claimMutation.mutateAsync({ reportPublicId: detail.publicId })
                  )
                }
                className="gap-1.5"
              >
                {claimMutation.isPending ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Hand className="h-3.5 w-3.5" />
                )}
                Claim Report
              </Button>
            </div>
          )}

          {detail.status === "reviewing" && isAssignedToOther && (
            <Alert>
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Assigned to another moderator</AlertTitle>
              <AlertDescription className="text-xs">
                Currently under review by{" "}
                <strong>{detail.assignedModerator?.name || "another moderator"}</strong>. Conflicting
                decisions are disabled.
              </AlertDescription>
            </Alert>
          )}

          {detail.status === "reviewing" && isAssignedToCurrent && (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="admin-resolution-note" className="text-xs font-medium">
                    Resolution Note (required, 3–1000 characters)
                  </Label>
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {resolutionNote.trim().length}/1000
                  </span>
                </div>
                <Textarea
                  id="admin-resolution-note"
                  value={resolutionNote}
                  onChange={(e) => {
                    setResolutionNote(e.target.value);
                    if (noteError) setNoteError(null);
                  }}
                  placeholder="Document your moderation review findings..."
                  rows={3}
                  maxLength={1000}
                  disabled={isMutating}
                />
                {noteError && (
                  <p role="alert" className="text-xs font-medium text-destructive">
                    {noteError}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={isMutating}
                  onClick={() => handleDecision("resolved")}
                  className="gap-1.5"
                >
                  {updateStatusMutation.isPending ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  Resolve Report
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isMutating}
                  onClick={() => handleDecision("dismissed")}
                  className="gap-1.5"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Dismiss Report
                </Button>
              </div>
            </div>
          )}

          {(detail.status === "resolved" || detail.status === "dismissed") && (
            <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold capitalize">Decision: {detail.status}</span>
                {detail.resolvedAt && (
                  <span className="text-muted-foreground">
                    {formatRelativeDate(detail.resolvedAt)} by{" "}
                    {detail.reviewedBy?.name || "Moderator"}
                  </span>
                )}
              </div>
              {detail.resolutionNote && (
                <p className="text-foreground whitespace-pre-wrap break-words">
                  {detail.resolutionNote}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Deliberate Video Moderation Controls */}
        {target?.videoExists && target.status && target.visibility && (
          <>
            <Separator />
            <div className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold">Deliberate Video Moderation</h3>
                <p className="text-xs text-muted-foreground">
                  Explicit administrator controls for this video. Blocked videos cannot be played by
                  anyone, including the creator or admins via normal playback routes.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {target.status === "ready" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={() => setActionDialog("block")}
                    className="gap-1.5"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    Block Video
                  </Button>
                )}
                {target.status === "blocked" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    onClick={() => setActionDialog("restore")}
                    className="gap-1.5"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restore Video
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setActionDialog("visibility")}
                  className="gap-1.5"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Change Visibility
                </Button>
              </div>
            </div>
          </>
        )}

        <Separator />

        {/* Audit History */}
        <Tabs defaultValue="report-audit" className="w-full">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="report-audit">
              Report History ({detail.auditLogs.length})
            </TabsTrigger>
            <TabsTrigger value="video-audit">
              Video History ({target?.history.length ?? 0})
            </TabsTrigger>
          </TabsList>
          <TabsContent value="report-audit" className="mt-3">
            <ModerationHistory entries={detail.auditLogs} />
          </TabsContent>
          <TabsContent value="video-audit" className="mt-3">
            <ModerationHistory
              entries={target?.history ?? []}
              emptyMessage="No video-level moderation history recorded yet."
            />
          </TabsContent>
        </Tabs>
      </CardContent>

      {actionDialog && target?.videoExists && target.status && target.visibility && (
        <ModerationActionDialog
          open={Boolean(actionDialog)}
          onOpenChange={(open) => {
            if (!open) setActionDialog(null);
          }}
          action={actionDialog}
          videoPublicId={target.videoPublicId}
          videoTitle={target.titleSnapshot}
          currentVisibility={target.visibility}
          currentStatus={target.status}
          linkedReportPublicId={detail.publicId}
          onSuccess={onQueueMutated}
        />
      )}
    </Card>
  );
}
