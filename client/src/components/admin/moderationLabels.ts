import type { ReportCategoryValue } from "@/components/video/ReportVideoDialog";

export type ReportStatusValue = "pending" | "reviewing" | "resolved" | "dismissed";

export const REPORT_CATEGORY_LABELS: Record<ReportCategoryValue, string> = {
  spam_misleading: "Spam or misleading",
  harassment_bullying: "Harassment / bullying",
  harmful_dangerous: "Harmful / dangerous",
  copyright: "Copyright",
  inappropriate: "Inappropriate",
  other: "Other",
};

export const REPORT_STATUS_META: Record<
  ReportStatusValue,
  { label: string; variant: "default" | "secondary" | "destructive" | "outline" }
> = {
  pending: { label: "Pending", variant: "destructive" },
  reviewing: { label: "Reviewing", variant: "default" },
  resolved: { label: "Resolved", variant: "secondary" },
  dismissed: { label: "Dismissed", variant: "outline" },
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  report_created: "Report Submitted",
  report_assigned: "Report Claimed",
  report_status_changed: "Status Updated",
  report_resolved: "Report Resolved",
  report_dismissed: "Report Dismissed",
  video_blocked: "Video Blocked",
  video_restored: "Video Restored",
  video_visibility_changed: "Visibility Changed",
};
