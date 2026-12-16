import { useAuth } from "@/_core/hooks/useAuth";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatRelativeDate } from "@/lib/format";
import { submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { CheckCircle2, Flag, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

export type ReportCategoryValue =
  | "spam_misleading"
  | "harassment_bullying"
  | "harmful_dangerous"
  | "copyright"
  | "inappropriate"
  | "other";

const REPORT_CATEGORY_OPTIONS: ReadonlyArray<{
  value: ReportCategoryValue;
  label: string;
  hint: string;
}> = [
  {
    value: "spam_misleading",
    label: "Spam or misleading content",
    hint: "Scams, repetitive promotion, or deceptive metadata",
  },
  {
    value: "harassment_bullying",
    label: "Harassment or bullying",
    hint: "Targeted abuse, intimidation, or personal attacks",
  },
  {
    value: "harmful_dangerous",
    label: "Harmful or dangerous content",
    hint: "Encourages physical harm, illegal acts, or dangerous challenges",
  },
  {
    value: "copyright",
    label: "Copyright concern",
    hint: "Unauthorized re-upload or intellectual property infringement",
  },
  {
    value: "inappropriate",
    label: "Inappropriate content",
    hint: "Graphic violence, hate speech, or sexually explicit material",
  },
  {
    value: "other",
    label: "Other",
    hint: "Requires a short explanation (at least 10 characters)",
  },
];

const CATEGORY_LABEL_MAP: Record<ReportCategoryValue, string> = {
  spam_misleading: "Spam or misleading content",
  harassment_bullying: "Harassment or bullying",
  harmful_dangerous: "Harmful or dangerous content",
  copyright: "Copyright concern",
  inappropriate: "Inappropriate content",
  other: "Other",
};

interface ReportVideoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  videoPublicId: string;
  videoTitle?: string;
}

export function ReportVideoDialog({
  open,
  onOpenChange,
  videoPublicId,
  videoTitle,
}: ReportVideoDialogProps) {
  const { isAuthenticated } = useAuth();
  const utils = trpc.useUtils();
  const [category, setCategory] = useState<ReportCategoryValue | "">("");
  const [description, setDescription] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCategory("");
      setDescription("");
      setValidationError(null);
    }
  }, [open, videoPublicId]);

  const statusQuery = trpc.report.getMyVideoStatus.useQuery(
    { videoPublicId },
    {
      enabled: open && isAuthenticated && Boolean(videoPublicId),
      retry: false,
    }
  );

  const submitMutation = trpc.report.submit.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.report.getMyVideoStatus.invalidate({ videoPublicId }),
        utils.report.listMine.invalidate(),
      ]);
      toast.success("Report submitted for moderation review.");
      onOpenChange(false);
    },
    onError: (err) => {
      const msg = err.message || "Could not submit report.";
      setValidationError(msg);
      toast.error(msg);
    },
  });

  const trimmedDescription = description.trim();
  const isSubmitting = submitMutation.isPending;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!category) {
      setValidationError("Please choose a reason for reporting this video.");
      return;
    }

    if (trimmedDescription.length > 1000) {
      setValidationError("Description cannot exceed 1000 characters.");
      return;
    }

    if (category === "other" && trimmedDescription.length < 10) {
      setValidationError(
        "Please provide at least 10 characters describing the issue when selecting 'Other'."
      );
      return;
    }

    void submitSafely(() =>
      submitMutation.mutateAsync({
        videoPublicId,
        category,
        description: trimmedDescription.length > 0 ? trimmedDescription : null,
      })
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Flag className="h-4 w-4 text-destructive" />
            Report video
          </DialogTitle>
          <DialogDescription className="line-clamp-1">
            {videoTitle || "Help keep MyTube safe by flagging policy concerns."}
          </DialogDescription>
        </DialogHeader>

        {!isAuthenticated ? (
          <div className="space-y-4 py-2 text-center">
            <p className="text-sm text-muted-foreground">
              Sign in to submit a video report. Reports are reviewed by moderators and never expose
              your identity to other viewers.
            </p>
            <Button asChild size="sm">
              <Link href="/auth" onClick={() => onOpenChange(false)}>
                Sign In
              </Link>
            </Button>
          </div>
        ) : statusQuery.isLoading ? (
          <div className="space-y-3 py-2">
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-20 w-full rounded-lg" />
          </div>
        ) : statusQuery.data?.hasActiveReport && statusQuery.data.activeReport ? (
          <div className="space-y-4 py-1">
            <Alert>
              <CheckCircle2 className="h-4 w-4" />
              <AlertTitle>You already have an active report</AlertTitle>
              <AlertDescription className="mt-1 space-y-2 text-xs">
                <p>
                  Our moderation team already received your report for this video. Duplicate active
                  reports are blocked while an earlier report is open.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Badge variant="outline">
                    {CATEGORY_LABEL_MAP[statusQuery.data.activeReport.category] ??
                      statusQuery.data.activeReport.category}
                  </Badge>
                  <Badge variant="secondary" className="capitalize">
                    Status: {statusQuery.data.activeReport.status}
                  </Badge>
                  <span className="text-muted-foreground">
                    Submitted {formatRelativeDate(statusQuery.data.activeReport.createdAt)}
                  </span>
                </div>
              </AlertDescription>
            </Alert>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Select a reason
              </Label>
              <RadioGroup
                value={category}
                onValueChange={(val) => {
                  setCategory(val as ReportCategoryValue);
                  setValidationError(null);
                }}
                className="gap-2"
                disabled={isSubmitting}
              >
                {REPORT_CATEGORY_OPTIONS.map((opt) => {
                  const id = `report-cat-${opt.value}`;
                  return (
                    <label
                      key={opt.value}
                      htmlFor={id}
                      className="flex cursor-pointer items-start gap-3 rounded-lg border border-border px-3 py-2.5 transition-colors hover:bg-muted/50 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
                    >
                      <RadioGroupItem value={opt.value} id={id} className="mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="text-sm font-medium leading-none">{opt.label}</div>
                        <p className="text-xs text-muted-foreground">{opt.hint}</p>
                      </div>
                    </label>
                  );
                })}
              </RadioGroup>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="report-description" className="text-xs font-medium">
                  Additional details {category === "other" ? "(required)" : "(optional)"}
                </Label>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {trimmedDescription.length}/1000
                </span>
              </div>
              <Textarea
                id="report-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                placeholder={
                  category === "other"
                    ? "Describe the issue (minimum 10 characters)..."
                    : "Provide timestamps or extra context for moderators (optional)..."
                }
                rows={3}
                maxLength={1000}
                disabled={isSubmitting}
              />
            </div>

            {validationError && (
              <p role="alert" className="text-xs font-medium text-destructive">
                {validationError}
              </p>
            )}

            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={isSubmitting} className="gap-1.5">
                {isSubmitting && <LoaderCircle className="h-4 w-4 animate-spin" />}
                Submit Report
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
