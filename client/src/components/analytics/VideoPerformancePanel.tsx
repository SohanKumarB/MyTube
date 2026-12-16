import { EmptyState } from "@/components/common/EmptyState";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatRatioPercent, formatRelativeDate, formatWatchDuration } from "@/lib/format";
import { trpc } from "@/lib/trpc";
import { formatDuration } from "@/lib/youtube";
import {
  ArrowLeft,
  BarChart3,
  Clock,
  ExternalLink,
  Eye,
  GitCompare,
  Info,
  Lock,
  MessageSquare,
  Play,
  Plus,
  ThumbsUp,
  Timer,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";
import { Link } from "wouter";

type RangeOption = "7d" | "30d" | "90d" | "all";
type GranularityOption = "day" | "week";
type CompareMetricOption = "views" | "watchSeconds" | "likes" | "comments";

export interface CreatorVideoOption {
  publicId: string;
  title: string;
  visibility: "public" | "unlisted" | "private";
  status: "processing" | "ready" | "blocked";
}

interface VideoPerformancePanelProps {
  publicId: string;
  creatorVideos: CreatorVideoOption[];
  onSelectVideo: (publicId: string) => void;
}

const COMPARE_COLORS = [
  "hsl(var(--primary))",
  "hsl(var(--chart-2, 173 58% 39%))",
  "hsl(var(--chart-3, 197 37% 24%))",
  "hsl(var(--chart-4, 43 74% 66%))",
  "hsl(var(--chart-5, 27 87% 67%))",
] as const;

const viewsChartConfig: ChartConfig = {
  views: {
    label: "Tracked Views",
    color: "hsl(var(--primary))",
  },
  watchMinutes: {
    label: "Tracked Watch Time (min)",
    color: "hsl(var(--chart-2, 173 58% 39%))",
  },
};

const engagementChartConfig: ChartConfig = {
  likes: {
    label: "Likes (retained)",
    color: "hsl(var(--primary))",
  },
  comments: {
    label: "Comments (retained)",
    color: "hsl(var(--chart-3, 197 37% 24%))",
  },
};

export function VideoPerformancePanel({
  publicId,
  creatorVideos,
  onSelectVideo,
}: VideoPerformancePanelProps) {
  const [range, setRange] = useState<RangeOption>("30d");
  const [granularity, setGranularity] = useState<GranularityOption>("day");
  const [compareIds, setCompareIds] = useState<string[]>([publicId]);
  const [compareMetric, setCompareMetric] = useState<CompareMetricOption>("views");

  useEffect(() => {
    setCompareIds((prev) => {
      const rest = prev.filter((id) => id !== publicId).slice(0, 4);
      return [publicId, ...rest];
    });
  }, [publicId]);

  const perfQuery = trpc.analytics.getVideoPerformance.useQuery(
    { publicId, range, granularity },
    { enabled: Boolean(publicId), retry: false, staleTime: 30_000 }
  );

  const validCompareIds = useMemo(
    () => Array.from(new Set(compareIds.filter(Boolean))).slice(0, 5),
    [compareIds]
  );

  const compareQuery = trpc.analytics.compareVideos.useQuery(
    { publicIds: validCompareIds, range, granularity },
    {
      enabled: Boolean(publicId) && validCompareIds.length >= 1 && Boolean(perfQuery.data),
      retry: false,
      staleTime: 30_000,
    }
  );

  if (perfQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 w-full rounded-xl" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((idx) => (
            <Skeleton key={idx} className="h-28 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-80 w-full rounded-xl" />
      </div>
    );
  }

  if (perfQuery.isError || !perfQuery.data) {
    const code = perfQuery.error?.data?.code;
    const isForbidden = code === "FORBIDDEN";
    const isNotFound = code === "NOT_FOUND";
    return (
      <div className="mx-auto max-w-xl space-y-4 py-8">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href="/studio">
            <ArrowLeft className="h-4 w-4" />
            Back to Creator Studio
          </Link>
        </Button>
        <EmptyState
          icon={isForbidden ? Lock : BarChart3}
          title={
            isForbidden
              ? "Analytics restricted"
              : isNotFound
                ? "Video not found"
                : "Could not load video analytics"
          }
          description={
            isForbidden
              ? "Only the video owner can inspect performance analytics for this video."
              : isNotFound
                ? "This video may have been deleted or the link is incorrect."
                : perfQuery.error?.message || "Please try again."
          }
          primaryAction={
            isForbidden || isNotFound
              ? { label: "Back to Creator Studio", href: "/studio" }
              : { label: "Retry", onClick: () => void perfQuery.refetch() }
          }
        />
      </div>
    );
  }

  const data = perfQuery.data;
  const video = data.video;
  const rangeLabelMap: Record<RangeOption, string> = {
    "7d": "Last 7 days",
    "30d": "Last 30 days",
    "90d": "Last 90 days",
    all: "All time",
  };

  const chartData = data.series.map((point) => ({
    ...point,
    watchMinutes: Number((point.watchSeconds / 60).toFixed(1)),
  }));

  const availableCompareCandidates = creatorVideos.filter((v) => !validCompareIds.includes(v.publicId));

  const comparisonChartConfig: ChartConfig = {};
  const comparisonSeriesKeys = (compareQuery.data?.videos ?? []).map((entry, idx) => {
    const key = `vid_${entry.video.publicId}`;
    comparisonChartConfig[key] = {
      label: entry.video.title,
      color: COMPARE_COLORS[idx % COMPARE_COLORS.length]!,
    };
    return { key, publicId: entry.video.publicId, title: entry.video.title, color: COMPARE_COLORS[idx % COMPARE_COLORS.length]! };
  });

  const comparisonChartData = (compareQuery.data?.series ?? []).map((pt) => {
    const row: Record<string, string | number> = {
      bucketKey: pt.bucketKey,
      label: pt.label,
    };
    for (const entry of comparisonSeriesKeys) {
      const m = pt.byVideo[entry.publicId];
      if (!m) {
        row[entry.key] = 0;
      } else if (compareMetric === "watchSeconds") {
        row[entry.key] = Number((m.watchSeconds / 60).toFixed(1));
      } else {
        row[entry.key] = m[compareMetric];
      }
    }
    return row;
  });

  const isZeroActivity =
    data.lifetime.views === 0 &&
    data.lifetime.likes === 0 &&
    data.lifetime.comments === 0 &&
    data.lifetime.trackedWatchSeconds === 0;

  return (
    <div className="space-y-6">
      {/* Navigation & Switcher Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Button asChild variant="ghost" size="sm" className="w-fit gap-1.5">
          <Link href="/studio">
            <ArrowLeft className="h-4 w-4" />
            Back to Creator Studio
          </Link>
        </Button>

        <div className="flex flex-wrap items-center gap-2">
          {creatorVideos.length > 0 && (
            <Select value={publicId} onValueChange={onSelectVideo}>
              <SelectTrigger className="w-56" aria-label="Select video to inspect">
                <SelectValue placeholder="Switch video" />
              </SelectTrigger>
              <SelectContent>
                {creatorVideos.map((v) => (
                  <SelectItem key={v.publicId} value={v.publicId}>
                    {v.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <Select value={range} onValueChange={(v) => setRange(v as RangeOption)}>
            <SelectTrigger className="w-36" aria-label="Video analytics date range">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7d">Last 7 days</SelectItem>
              <SelectItem value="30d">Last 30 days</SelectItem>
              <SelectItem value="90d">Last 90 days</SelectItem>
              <SelectItem value="all">All time</SelectItem>
            </SelectContent>
          </Select>

          <div className="inline-flex rounded-md border border-border bg-card p-0.5">
            <Button
              type="button"
              size="sm"
              variant={granularity === "day" ? "default" : "ghost"}
              onClick={() => setGranularity("day")}
              className="h-8 px-3 text-xs"
            >
              Daily
            </Button>
            <Button
              type="button"
              size="sm"
              variant={granularity === "week" ? "default" : "ghost"}
              onClick={() => setGranularity("week")}
              className="h-8 px-3 text-xs"
            >
              Weekly
            </Button>
          </div>
        </div>
      </div>

      {/* Video Summary Card */}
      <Card>
        <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center">
            <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-muted sm:w-44">
              {video.thumbnailUrl ? (
                <img
                  src={video.thumbnailUrl}
                  alt={video.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                  <Play className="h-6 w-6" />
                </div>
              )}
              <span className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                {formatDuration(video.durationSeconds)}
              </span>
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="capitalize">
                  {video.visibility}
                </Badge>
                <Badge
                  variant={video.status === "blocked" ? "destructive" : "secondary"}
                  className="capitalize"
                >
                  {video.status}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  Uploaded {formatRelativeDate(video.createdAt)}
                </span>
              </div>
              <h1 className="line-clamp-2 text-xl font-bold tracking-tight text-foreground">
                {video.title}
              </h1>
              <p className="text-xs text-muted-foreground">
                UTC window: {data.startDayKey} to {data.endDayKey}
              </p>
            </div>
          </div>

          <Button asChild variant="outline" size="sm" className="w-fit shrink-0 gap-1.5">
            <Link href={`/watch/${video.publicId}`}>
              <ExternalLink className="h-4 w-4" />
              Watch Video
            </Link>
          </Button>
        </CardContent>
      </Card>

      {/* Honest Data Limitations Notice */}
      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>Analytics Scope & Historical Coverage</AlertTitle>
        <AlertDescription className="text-xs space-y-1">
          <p>
            <strong>Tracked views</strong> and <strong>Tracked Watch Time</strong> begin from Stage
            C1 telemetry activation
            {data.trackingStartDayKey
              ? ` (${data.trackingStartDayKey} UTC for this video)`
              : " (no tracked playback recorded yet)"}
            . Average tracked watch time divides only tracked watch seconds by tracked views (never
            by pre-C1 lifetime views) and may exceed duration when viewers replay sections.
          </p>
          <p>
            Likes and comments reflect currently retained database records (unlikes and deleted
            comments are removed from tables). Subscriber attribution per video is not tracked.
          </p>
        </AlertDescription>
      </Alert>

      {isZeroActivity && (
        <Alert>
          <BarChart3 className="h-4 w-4" />
          <AlertTitle>No activity recorded for this video yet</AlertTitle>
          <AlertDescription className="text-xs">
            Views, tracked watch time, likes, and comments will appear here automatically once
            viewers watch or engage with this video.
          </AlertDescription>
        </Alert>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Lifetime Views
            </CardDescription>
            <Eye className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {data.lifetime.views.toLocaleString()}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.inRange.views.toLocaleString()} tracked in {rangeLabelMap[range].toLowerCase()}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Tracked Watch Time
            </CardDescription>
            <Clock className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {formatWatchDuration(data.inRange.watchSeconds)}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Lifetime tracked: {formatWatchDuration(data.lifetime.trackedWatchSeconds)}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Avg. Tracked Watch
            </CardDescription>
            <Timer className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {formatWatchDuration(data.inRange.avgWatchSecondsPerTrackedView)}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Lifetime avg: {formatWatchDuration(data.lifetime.avgWatchSecondsPerTrackedView)} per
              tracked view
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Likes & Rate
            </CardDescription>
            <ThumbsUp className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {data.lifetime.likes.toLocaleString()}
              <span className="ml-2 text-sm font-medium text-muted-foreground">
                ({formatRatioPercent(data.lifetime.likeToViewRatio)})
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.inRange.likes.toLocaleString()} in range (
              {formatRatioPercent(data.inRange.likeToViewRatio)} of tracked views)
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Comments & Rate
            </CardDescription>
            <MessageSquare className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {data.lifetime.comments.toLocaleString()}
              <span className="ml-2 text-sm font-medium text-muted-foreground">
                ({formatRatioPercent(data.lifetime.commentToViewRatio)})
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.lifetime.topLevelComments} top-level · {data.lifetime.replyComments} replies
              (combined rate: {formatRatioPercent(data.inRange.commentToViewRatio)} in range)
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Primary Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tracked Views & Watch Time</CardTitle>
            <CardDescription>
              {granularity === "week" ? "Weekly UTC buckets" : "Daily UTC buckets"} (
              {rangeLabelMap[range]})
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ChartContainer config={viewsChartConfig} className="h-64 w-full">
              <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tickLine={false} axisLine={false} allowDecimals={false} width={36} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Area
                  type="monotone"
                  dataKey="views"
                  stroke="var(--color-views)"
                  fill="var(--color-views)"
                  fillOpacity={0.18}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="watchMinutes"
                  stroke="var(--color-watchMinutes)"
                  fill="var(--color-watchMinutes)"
                  fillOpacity={0.12}
                  strokeWidth={2}
                />
              </AreaChart>
            </ChartContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recorded Engagement Events</CardTitle>
            <CardDescription>
              Retained likes and comments ({rangeLabelMap[range].toLowerCase()})
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ChartContainer config={engagementChartConfig} className="h-64 w-full">
              <BarChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tickLine={false} axisLine={false} allowDecimals={false} width={36} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar dataKey="likes" fill="var(--color-likes)" radius={[4, 4, 0, 0]} />
                <Bar dataKey="comments" fill="var(--color-comments)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ChartContainer>
          </CardContent>
        </Card>
      </div>

      {/* Video Comparison Section */}
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <GitCompare className="h-4 w-4 text-primary" />
                Compare With Your Other Videos
              </CardTitle>
              <CardDescription>
                Compare 1–5 of your uploaded videos over the same UTC window (
                {rangeLabelMap[range].toLowerCase()}).
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {validCompareIds.length < 5 && availableCompareCandidates.length > 0 && (
                <Select
                  value=""
                  onValueChange={(vidId) => {
                    if (vidId && !validCompareIds.includes(vidId) && validCompareIds.length < 5) {
                      setCompareIds((prev) => [...prev, vidId]);
                    }
                  }}
                >
                  <SelectTrigger className="w-48" aria-label="Add video to comparison">
                    <div className="flex items-center gap-1.5 text-xs">
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add video to compare</span>
                    </div>
                  </SelectTrigger>
                  <SelectContent>
                    {availableCompareCandidates.map((cand) => (
                      <SelectItem key={cand.publicId} value={cand.publicId}>
                        {cand.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              <Select
                value={compareMetric}
                onValueChange={(val) => setCompareMetric(val as CompareMetricOption)}
              >
                <SelectTrigger className="w-44" aria-label="Comparison chart metric">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="views">Tracked Views</SelectItem>
                  <SelectItem value="watchSeconds">Tracked Watch Time (min)</SelectItem>
                  <SelectItem value="likes">Likes (retained)</SelectItem>
                  <SelectItem value="comments">Comments (retained)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {(compareQuery.data?.videos ?? []).map((entry, idx) => {
              const isCurrent = entry.video.publicId === publicId;
              return (
                <Badge
                  key={entry.video.publicId}
                  variant={isCurrent ? "default" : "secondary"}
                  className="gap-1.5 py-1"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: COMPARE_COLORS[idx % COMPARE_COLORS.length] }}
                  />
                  <span className="max-w-44 truncate">{entry.video.title}</span>
                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() =>
                        setCompareIds((prev) => prev.filter((id) => id !== entry.video.publicId))
                      }
                      aria-label={`Remove ${entry.video.title} from comparison`}
                      className="ml-0.5 rounded-full hover:opacity-75"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </Badge>
              );
            })}
          </div>
        </CardHeader>

        <CardContent className="space-y-6">
          {compareQuery.isLoading ? (
            <Skeleton className="h-64 w-full rounded-lg" />
          ) : compareQuery.isError ? (
            <EmptyState
              icon={GitCompare}
              title="Could not load video comparison"
              description={compareQuery.error.message || "Please try again."}
              primaryAction={{ label: "Retry", onClick: () => void compareQuery.refetch() }}
            />
          ) : (
            <>
              <ChartContainer config={comparisonChartConfig} className="h-64 w-full">
                <LineChart
                  data={comparisonChartData}
                  margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis tickLine={false} axisLine={false} allowDecimals={false} width={36} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  {comparisonSeriesKeys.map((seriesItem) => (
                    <Line
                      key={seriesItem.key}
                      type="monotone"
                      dataKey={seriesItem.key}
                      stroke={seriesItem.color}
                      strokeWidth={2}
                      dot={false}
                    />
                  ))}
                </LineChart>
              </ChartContainer>

              <div className="overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Video</TableHead>
                      <TableHead>Lifetime Views</TableHead>
                      <TableHead>Range Views</TableHead>
                      <TableHead>Watch Time</TableHead>
                      <TableHead>Avg Watch / View</TableHead>
                      <TableHead>Likes (Rate)</TableHead>
                      <TableHead>Comments (Rate)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(compareQuery.data?.videos ?? []).map((entry) => {
                      const isCurrent = entry.video.publicId === publicId;
                      return (
                        <TableRow
                          key={entry.video.publicId}
                          className={isCurrent ? "bg-muted/40" : undefined}
                        >
                          <TableCell className="max-w-xs">
                            <Link
                              href={`/studio/videos/${entry.video.publicId}`}
                              className="line-clamp-1 font-semibold hover:text-primary"
                            >
                              {entry.video.title}
                            </Link>
                          </TableCell>
                          <TableCell className="tabular-nums text-xs">
                            {entry.lifetime.views.toLocaleString()}
                          </TableCell>
                          <TableCell className="tabular-nums text-xs">
                            {entry.inRange.views.toLocaleString()}
                          </TableCell>
                          <TableCell className="tabular-nums text-xs">
                            {formatWatchDuration(entry.inRange.watchSeconds)}
                          </TableCell>
                          <TableCell className="tabular-nums text-xs">
                            {formatWatchDuration(entry.inRange.avgWatchSecondsPerTrackedView)}
                          </TableCell>
                          <TableCell className="tabular-nums text-xs">
                            {entry.inRange.likes.toLocaleString()} (
                            {formatRatioPercent(entry.inRange.likeToViewRatio)})
                          </TableCell>
                          <TableCell className="tabular-nums text-xs">
                            {entry.inRange.comments.toLocaleString()} (
                            {formatRatioPercent(entry.inRange.commentToViewRatio)})
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
