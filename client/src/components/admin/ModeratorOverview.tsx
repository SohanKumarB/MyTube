import { AUDIT_ACTION_LABELS } from "@/components/admin/moderationLabels";
import { EmptyState } from "@/components/common/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeDate } from "@/lib/format";
import { trpc } from "@/lib/trpc";
import {
  Activity,
  Ban,
  CheckCircle2,
  Clock,
  Eye,
  ShieldAlert,
  XCircle,
} from "lucide-react";

interface ModeratorOverviewProps {
  onSelectReport?: (reportPublicId: string) => void;
}

export function ModeratorOverview({ onSelectReport }: ModeratorOverviewProps) {
  const overviewQuery = trpc.admin.getModerationOverview.useQuery(undefined, {
    staleTime: 15_000,
  });

  if (overviewQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {[1, 2, 3, 4, 5].map((idx) => (
            <Skeleton key={idx} className="h-24 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  if (overviewQuery.isError || !overviewQuery.data) {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Could not load moderation overview"
        description={overviewQuery.error?.message || "Please try again."}
        primaryAction={{ label: "Retry", onClick: () => void overviewQuery.refetch() }}
      />
    );
  }

  const { counts, recentActivity } = overviewQuery.data;

  const kpis = [
    {
      label: "Pending Reports",
      value: counts.pending,
      icon: Clock,
      tone: "text-destructive",
    },
    {
      label: "Under Review",
      value: counts.reviewing,
      icon: Eye,
      tone: "text-primary",
    },
    {
      label: "Resolved",
      value: counts.resolved,
      icon: CheckCircle2,
      tone: "text-emerald-600 dark:text-emerald-400",
    },
    {
      label: "Dismissed",
      value: counts.dismissed,
      icon: XCircle,
      tone: "text-muted-foreground",
    },
    {
      label: "Blocked Videos",
      value: counts.blockedVideos,
      icon: Ban,
      tone: "text-destructive",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {kpis.map((item) => {
          const Icon = item.icon;
          return (
            <Card key={item.label}>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardDescription className="text-xs font-semibold uppercase tracking-wider">
                  {item.label}
                </CardDescription>
                <Icon className={`h-4 w-4 ${item.tone}`} />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold tabular-nums">
                  {item.value.toLocaleString()}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="h-4 w-4 text-primary" />
            Recent Moderation Activity
          </CardTitle>
          <CardDescription>
            Latest append-only report and video moderation audit events from SQLite.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {recentActivity.length === 0 ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              No moderation activity recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {recentActivity.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="text-[11px]">
                        {AUDIT_ACTION_LABELS[entry.action] ?? entry.action}
                      </Badge>
                      {entry.fromStatus && entry.toStatus && (
                        <span className="text-xs text-muted-foreground">
                          {entry.fromStatus} → {entry.toStatus}
                        </span>
                      )}
                      {!entry.fromStatus && entry.toStatus && (
                        <span className="text-xs text-muted-foreground">→ {entry.toStatus}</span>
                      )}
                      {entry.reportPublicId && onSelectReport && (
                        <button
                          type="button"
                          onClick={() => onSelectReport(entry.reportPublicId!)}
                          className="text-xs font-medium text-primary hover:underline"
                        >
                          Report #{entry.reportPublicId}
                        </button>
                      )}
                    </div>
                    {entry.videoTitleSnapshot && (
                      <p className="line-clamp-1 text-xs font-medium text-foreground">
                        Video: {entry.videoTitleSnapshot}
                        {entry.videoPublicId ? ` (${entry.videoPublicId})` : ""}
                      </p>
                    )}
                    {entry.note && (
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap break-words">
                        Note: {entry.note}
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 text-xs text-muted-foreground sm:text-right">
                    <div>{entry.actor?.name || "System"}</div>
                    <div>{formatRelativeDate(entry.createdAt)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
