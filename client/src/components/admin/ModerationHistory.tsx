import { AUDIT_ACTION_LABELS } from "@/components/admin/moderationLabels";
import { Badge } from "@/components/ui/badge";
import { formatRelativeDate } from "@/lib/format";
import { Shield } from "lucide-react";

export interface AuditHistoryItem {
  id: number;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: Date | string | number;
  actor: {
    userId: number;
    name: string | null;
    role: "user" | "admin";
  } | null;
}

export function ModerationHistory({
  entries,
  emptyMessage = "No moderation events recorded yet.",
}: {
  entries: AuditHistoryItem[];
  emptyMessage?: string;
}) {
  if (entries.length === 0) {
    return <p className="text-xs text-muted-foreground">{emptyMessage}</p>;
  }

  return (
    <div className="space-y-3">
      {entries.map((entry) => (
        <div
          key={entry.id}
          className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs space-y-1"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="text-[11px]">
                {AUDIT_ACTION_LABELS[entry.action] ?? entry.action}
              </Badge>
              {(entry.fromStatus || entry.toStatus) && (
                <span className="text-muted-foreground">
                  {entry.fromStatus ? `${entry.fromStatus} → ` : "→ "}
                  {entry.toStatus ?? ""}
                </span>
              )}
            </div>
            <span className="text-[11px] text-muted-foreground">
              {formatRelativeDate(entry.createdAt)}
            </span>
          </div>
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
            {entry.actor?.role === "admin" && <Shield className="h-3 w-3 text-primary" />}
            <span>Actor: {entry.actor?.name || "Deleted User"}</span>
          </div>
          {entry.note && (
            <p className="pt-0.5 text-foreground/90 whitespace-pre-wrap break-words">
              {entry.note}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
