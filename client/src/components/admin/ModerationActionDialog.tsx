import { Alert, AlertDescription } from "@/components/ui/alert";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { AlertTriangle, Ban, Eye, LoaderCircle, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export type ModerationActionKind = "block" | "restore" | "visibility";

interface ModerationActionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: ModerationActionKind;
  videoPublicId: string;
  videoTitle: string;
  currentVisibility: "public" | "unlisted" | "private";
  currentStatus: "processing" | "ready" | "blocked";
  linkedReportPublicId?: string | null;
  onSuccess?: () => void;
}

export function ModerationActionDialog({
  open,
  onOpenChange,
  action,
  videoPublicId,
  videoTitle,
  currentVisibility,
  currentStatus,
  linkedReportPublicId,
  onSuccess,
}: ModerationActionDialogProps) {
  const utils = trpc.useUtils();
  const [reason, setReason] = useState("");
  const [visibility, setVisibility] = useState<"public" | "unlisted" | "private">(
    currentVisibility === "public" ? "private" : "public"
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setReason("");
      setErrorMsg(null);
      setVisibility(currentVisibility === "public" ? "private" : "public");
    }
  }, [open, currentVisibility, videoPublicId, action]);

  const invalidateAll = async () => {
    await Promise.all([
      utils.admin.getModerationOverview.invalidate(),
      utils.admin.searchReports.invalidate(),
      utils.admin.getVideoModerationTarget.invalidate({ videoPublicId }),
      utils.admin.getVideoModerationHistory.invalidate({ videoPublicId }),
      utils.report.adminGetById.invalidate(),
    ]);
  };

  const handleMutationError = async (err: { message?: string; data?: { code?: string } | null }) => {
    const msg = err.message || "Moderation action failed.";
    setErrorMsg(msg);
    toast.error(msg);
    if (err.data?.code === "CONFLICT") {
      onSuccess?.();
      await invalidateAll();
    }
  };

  const blockMutation = trpc.admin.blockVideo.useMutation({
    onSuccess: async () => {
      await invalidateAll();
      toast.success("Video blocked and audit entry recorded.");
      onSuccess?.();
      onOpenChange(false);
    },
    onError: (err) => {
      void handleMutationError(err);
    },
  });

  const restoreMutation = trpc.admin.restoreVideo.useMutation({
    onSuccess: async () => {
      await invalidateAll();
      toast.success("Video restored cleanly with original visibility preserved.");
      onSuccess?.();
      onOpenChange(false);
    },
    onError: (err) => {
      void handleMutationError(err);
    },
  });

  const visibilityMutation = trpc.admin.setVideoVisibility.useMutation({
    onSuccess: async () => {
      await invalidateAll();
      toast.success("Video visibility updated and audit entry recorded.");
      onSuccess?.();
      onOpenChange(false);
    },
    onError: (err) => {
      void handleMutationError(err);
    },
  });

  const isPending =
    blockMutation.isPending || restoreMutation.isPending || visibilityMutation.isPending;

  const trimmedReason = reason.trim();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPending) return;
    setErrorMsg(null);

    if (trimmedReason.length < 3 || trimmedReason.length > 1000) {
      setErrorMsg("Please enter a moderation reason between 3 and 1000 characters.");
      return;
    }

    if (action === "visibility" && visibility === currentVisibility) {
      setErrorMsg(`Visibility is already set to '${currentVisibility}'.`);
      return;
    }

    if (action === "block") {
      void submitSafely(() =>
        blockMutation.mutateAsync({
          videoPublicId,
          reason: trimmedReason,
          linkedReportPublicId: linkedReportPublicId ?? null,
        })
      );
    } else if (action === "restore") {
      void submitSafely(() =>
        restoreMutation.mutateAsync({
          videoPublicId,
          reason: trimmedReason,
          linkedReportPublicId: linkedReportPublicId ?? null,
        })
      );
    } else {
      void submitSafely(() =>
        visibilityMutation.mutateAsync({
          videoPublicId,
          visibility,
          reason: trimmedReason,
          linkedReportPublicId: linkedReportPublicId ?? null,
        })
      );
    }
  };

  const title =
    action === "block"
      ? "Confirm Block Video"
      : action === "restore"
        ? "Confirm Restore Video"
        : "Change Video Visibility";

  const Icon = action === "block" ? Ban : action === "restore" ? RotateCcw : Eye;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon className="h-4 w-4 text-primary" />
            {title}
          </DialogTitle>
          <DialogDescription className="line-clamp-1">
            {videoTitle} ({videoPublicId})
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {action === "block" && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">
                Blocking transitions status from <strong>ready</strong> to{" "}
                <strong>blocked</strong>. The video and thumbnail will no longer be playable or
                discoverable (including by the owner). Existing visibility ({currentVisibility}) is
                preserved.
              </AlertDescription>
            </Alert>
          )}

          {action === "restore" && (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">
                Restoring transitions status from <strong>blocked</strong> to{" "}
                <strong>ready</strong> while strictly preserving its current{" "}
                <strong>{currentVisibility}</strong> visibility.
              </AlertDescription>
            </Alert>
          )}

          {action === "visibility" && (
            <div className="space-y-1.5">
              <Label htmlFor="mod-visibility-select" className="text-xs font-medium">
                New Visibility (current: {currentVisibility}, status remains {currentStatus})
              </Label>
              <Select
                value={visibility}
                onValueChange={(v) => setVisibility(v as "public" | "unlisted" | "private")}
                disabled={isPending}
              >
                <SelectTrigger id="mod-visibility-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["public", "unlisted", "private"] as const)
                    .filter((opt) => opt !== currentVisibility)
                    .map((opt) => (
                      <SelectItem key={opt} value={opt} className="capitalize">
                        {opt}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="mod-action-reason" className="text-xs font-medium">
                Moderation Reason (required)
              </Label>
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {trimmedReason.length}/1000
              </span>
            </div>
            <Textarea
              id="mod-action-reason"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="Explain why this moderation action is being taken (3–1000 characters)..."
              rows={3}
              maxLength={1000}
              disabled={isPending}
            />
          </div>

          {errorMsg && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {errorMsg}
            </p>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant={action === "block" ? "destructive" : "default"}
              disabled={isPending}
              className="gap-1.5"
            >
              {isPending && <LoaderCircle className="h-4 w-4 animate-spin" />}
              Confirm Action
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
