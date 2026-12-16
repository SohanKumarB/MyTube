import {
  REPORT_CATEGORY_LABELS,
  REPORT_STATUS_META,
  type ReportStatusValue,
} from "@/components/admin/moderationLabels";
import { EmptyState } from "@/components/common/EmptyState";
import type { ReportCategoryValue } from "@/components/video/ReportVideoDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeDate } from "@/lib/format";
import { reconcilePaginatedPage } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { AlertCircle, Flag, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface ReportQueueProps {
  status: ReportStatusValue | "all";
  category: ReportCategoryValue | "all";
  search: string;
  refreshSignal?: number;
  selectedReportPublicId: string | null;
  onSelectReport: (reportPublicId: string) => void;
}

export function ReportQueue({
  status,
  category,
  search,
  refreshSignal = 0,
  selectedReportPublicId,
  onSelectReport,
}: ReportQueueProps) {
  const utils = trpc.useUtils();
  const [offset, setOffset] = useState(0);
  const [entries, setEntries] = useState<
    Array<{
      publicId: string;
      videoPublicId: string;
      videoTitleSnapshot: string;
      videoAvailable: boolean;
      videoStatus: "processing" | "ready" | "blocked" | null;
      videoVisibility: "public" | "unlisted" | "private" | null;
      category: ReportCategoryValue;
      status: ReportStatusValue;
      assignedModerator: { userId: number; name: string | null } | null;
      createdAt: Date;
    }>
  >([]);

  const filterKey = JSON.stringify([status, category, search.trim()]);
  const prevFilterKeyRef = useRef(filterKey);
  const prevRefreshSignalRef = useRef(refreshSignal);
  const isAppendRef = useRef(false);

  useEffect(() => {
    if (prevFilterKeyRef.current !== filterKey) {
      prevFilterKeyRef.current = filterKey;
      isAppendRef.current = false;
      setOffset(0);
      setEntries([]);
    }
  }, [filterKey]);

  useEffect(() => {
    if (prevRefreshSignalRef.current !== refreshSignal) {
      prevRefreshSignalRef.current = refreshSignal;
      isAppendRef.current = false;
      if (offset !== 0) {
        void utils.admin.searchReports.reset();
        setOffset(0);
      }
    }
  }, [refreshSignal, offset, utils.admin.searchReports]);

  const queueQuery = trpc.admin.searchReports.useQuery(
    {
      status: status === "all" ? undefined : status,
      category: category === "all" ? undefined : category,
      search: search.trim() || undefined,
      limit: 20,
      offset,
    },
    { staleTime: 10_000 }
  );

  useEffect(() => {
    if (!queueQuery.data) return;
    const result = reconcilePaginatedPage(
      entries,
      queueQuery.data.items,
      offset,
      isAppendRef.current,
      (item) => item.publicId
    );
    isAppendRef.current = false;

    if (result.shouldResetToFirstPage) {
      void utils.admin.searchReports.reset();
      setOffset(0);
      return;
    }

    setEntries(result.items);
    // Intentionally omit `entries` from deps so setting `entries` does not re-trigger reconciliation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueQuery.data, offset, utils.admin.searchReports]);

  const handleRefresh = () => {
    isAppendRef.current = false;
    if (offset !== 0) {
      void utils.admin.searchReports.reset();
      setOffset(0);
    } else {
      void queueQuery.refetch();
    }
  };

  if (queueQuery.isLoading && entries.length === 0) {
    return (
      <div className="space-y-3">
        {[1, 2, 3, 4].map((idx) => (
          <Skeleton key={idx} className="h-24 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (queueQuery.isError && entries.length === 0) {
    return (
      <EmptyState
        icon={AlertCircle}
        title="Could not load moderation queue"
        description={queueQuery.error?.message || "Please try again."}
        primaryAction={{ label: "Retry", onClick: handleRefresh }}
      />
    );
  }

  if (entries.length === 0) {
    return (
      <EmptyState
        icon={Flag}
        title="No matching reports"
        description="No content reports match your current filter selection."
      />
    );
  }

  const hasMore = Boolean(queueQuery.data?.hasMore && queueQuery.data?.nextOffset !== null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Showing {entries.length} report{entries.length === 1 ? "" : "s"}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleRefresh}
          disabled={queueQuery.isFetching}
          className="h-7 gap-1 px-2 text-xs"
        >
          <RefreshCw className={`h-3 w-3 ${queueQuery.isFetching ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      <div className="space-y-2">
        {entries.map((item) => {
          const statusMeta = REPORT_STATUS_META[item.status];
          const isSelected = selectedReportPublicId === item.publicId;
          return (
            <Card
              key={item.publicId}
              className={`transition-colors ${
                isSelected ? "border-primary bg-primary/5" : "hover:bg-muted/40"
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectReport(item.publicId)}
                className="w-full p-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={statusMeta.variant} className="text-[11px]">
                      {statusMeta.label}
                    </Badge>
                    <Badge variant="outline" className="text-[11px]">
                      {REPORT_CATEGORY_LABELS[item.category] ?? item.category}
                    </Badge>
                    {!item.videoAvailable ? (
                      <Badge variant="secondary" className="text-[11px]">
                        Deleted Video
                      </Badge>
                    ) : item.videoStatus === "blocked" ? (
                      <Badge variant="destructive" className="text-[11px]">
                        Blocked
                      </Badge>
                    ) : null}
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {formatRelativeDate(item.createdAt)}
                  </span>
                </div>

                <div className="mt-2 line-clamp-1 text-sm font-semibold text-foreground">
                  {item.videoTitleSnapshot}
                </div>

                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>
                    Video: <code className="text-[10px]">{item.videoPublicId}</code> · Report{" "}
                    <code className="text-[10px]">{item.publicId}</code>
                  </span>
                  <span>
                    {item.assignedModerator?.name
                      ? `Assigned: ${item.assignedModerator.name}`
                      : "Unassigned"}
                  </span>
                </div>
              </button>
            </Card>
          );
        })}
      </div>

      {hasMore && (
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={queueQuery.isFetching}
            onClick={() => {
              if (queueQuery.isFetching) return;
              if (queueQuery.data?.nextOffset !== null && queueQuery.data?.nextOffset !== undefined) {
                isAppendRef.current = true;
                setOffset(queueQuery.data.nextOffset);
              }
            }}
            className="gap-1.5"
          >
            {queueQuery.isFetching && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            Load More Reports
          </Button>
        </div>
      )}
    </div>
  );
}
