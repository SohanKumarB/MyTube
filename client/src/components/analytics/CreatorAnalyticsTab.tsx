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
import { formatWatchDuration } from "@/lib/format";
import { trpc } from "@/lib/trpc";
import { formatDuration } from "@/lib/youtube";
import {
  BarChart3,
  Clock,
  Eye,
  Film,
  Info,
  MessageSquare,
  ThumbsUp,
  Users,
} from "lucide-react";
import { useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { Link } from "wouter";

type RangeOption = "7d" | "30d" | "90d" | "all";
type GranularityOption = "day" | "week";

const viewsChartConfig: ChartConfig = {
  views: {
    label: "Daily Views (tracked)",
    color: "hsl(var(--primary))",
  },
  watchMinutes: {
    label: "Tracked Watch Time (min)",
    color: "hsl(var(--chart-2, 173 58% 39%))",
  },
};

const engagementChartConfig: ChartConfig = {
  likes: {
    label: "Likes",
    color: "hsl(var(--primary))",
  },
  comments: {
    label: "Comments",
    color: "hsl(var(--chart-3, 197 37% 24%))",
  },
  newSubscribers: {
    label: "New Subscribers",
    color: "hsl(var(--chart-4, 43 74% 66%))",
  },
};

export function CreatorAnalyticsTab() {
  const [range, setRange] = useState<RangeOption>("30d");
  const [granularity, setGranularity] = useState<GranularityOption>("day");

  const analyticsQuery = trpc.analytics.getCreatorOverview.useQuery(
    { range, granularity },
    { staleTime: 30_000 }
  );

  if (analyticsQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((idx) => (
            <Skeleton key={idx} className="h-28 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-80 w-full rounded-xl" />
      </div>
    );
  }

  if (analyticsQuery.isError || !analyticsQuery.data) {
    return (
      <EmptyState
        icon={BarChart3}
        title="Could not load channel analytics"
        description={analyticsQuery.error?.message || "Please try again."}
        primaryAction={{ label: "Retry", onClick: () => void analyticsQuery.refetch() }}
      />
    );
  }

  const data = analyticsQuery.data;

  if (data.totalVideos === 0 && data.lifetime.subscribers === 0) {
    return (
      <EmptyState
        icon={BarChart3}
        title="No channel analytics yet"
        description="Upload your first video to start tracking views, likes, comments, subscriber growth, and tracked watch time."
        primaryAction={{ label: "Upload First Video", href: "/upload" }}
      />
    );
  }

  const chartData = data.series.map((point) => ({
    ...point,
    watchMinutes: Number((point.watchSeconds / 60).toFixed(1)),
  }));

  const rangeLabelMap: Record<RangeOption, string> = {
    "7d": "Last 7 days",
    "30d": "Last 30 days",
    "90d": "Last 90 days",
    all: "All time",
  };

  return (
    <div className="space-y-6">
      {/* Filter Controls */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Channel Overview</h2>
          <p className="text-xs text-muted-foreground">
            UTC window: {data.startDayKey} to {data.endDayKey}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={range} onValueChange={(val) => setRange(val as RangeOption)}>
            <SelectTrigger className="w-36" aria-label="Analytics date range">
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

      {/* Honest Telemetry Tracking Notice */}
      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>Tracked Watch Time & Daily Views Notice</AlertTitle>
        <AlertDescription className="text-xs">
          Lifetime views, likes, comments, and subscribers reflect all database records. Daily view
          breakdowns and <strong>tracked watch time</strong> only accumulate from active playback
          telemetry onward
          {data.trackingStartDayKey
            ? ` (first recorded on ${data.trackingStartDayKey} UTC). Pre-existing historical views are included in Lifetime Views without retroactive daily estimation.`
            : " (no daily telemetry events recorded yet)."}
        </AlertDescription>
      </Alert>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
              Likes & Comments
            </CardDescription>
            <ThumbsUp className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {(data.lifetime.likes + data.lifetime.comments).toLocaleString()}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.inRange.likes.toLocaleString()} likes · {data.inRange.comments.toLocaleString()} comments ({rangeLabelMap[range].toLowerCase()})
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardDescription className="text-xs font-semibold uppercase tracking-wider">
              Subscribers
            </CardDescription>
            <Users className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {data.lifetime.subscribers.toLocaleString()}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              +{data.inRange.newSubscribers.toLocaleString()} new in {rangeLabelMap[range].toLowerCase()}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Views & Tracked Watch Time</CardTitle>
            <CardDescription>
              {granularity === "week" ? "Weekly UTC buckets" : "Daily UTC buckets"} ({rangeLabelMap[range]})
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
            <CardTitle className="text-base">Audience Engagement</CardTitle>
            <CardDescription>
              Likes, comments, and new subscribers ({rangeLabelMap[range].toLowerCase()})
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
                <Bar
                  dataKey="newSubscribers"
                  fill="var(--color-newSubscribers)"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ChartContainer>
          </CardContent>
        </Card>
      </div>

      {/* Top Videos */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Top Videos</CardTitle>
          <CardDescription>
            Ordered by lifetime views across your {data.totalVideos} uploaded video
            {data.totalVideos === 1 ? "" : "s"} ({data.publicVideos} public).
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {data.topVideos.length === 0 ? (
            <div className="p-6 text-sm text-muted-foreground">No videos uploaded yet.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Video</TableHead>
                  <TableHead>Visibility</TableHead>
                  <TableHead>Views</TableHead>
                  <TableHead>Likes</TableHead>
                  <TableHead>Comments</TableHead>
                  <TableHead>Tracked Watch Time</TableHead>
                  <TableHead className="text-right">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.topVideos.map((vid) => (
                  <TableRow key={vid.publicId}>
                    <TableCell className="max-w-xs">
                      <div className="flex items-center gap-2.5">
                        <Film className="h-4 w-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <Link
                            href={`/watch/${vid.publicId}`}
                            className="line-clamp-1 font-semibold text-foreground hover:text-primary"
                          >
                            {vid.title}
                          </Link>
                          <p className="text-[11px] text-muted-foreground tabular-nums">
                            {formatDuration(vid.durationSeconds)}
                          </p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="capitalize">
                        {vid.visibility}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular-nums text-xs">
                      {vid.viewsCount.toLocaleString()}
                    </TableCell>
                    <TableCell className="tabular-nums text-xs">
                      <span className="inline-flex items-center gap-1">
                        <ThumbsUp className="h-3 w-3 text-muted-foreground" />
                        {vid.likesCount.toLocaleString()}
                      </span>
                    </TableCell>
                    <TableCell className="tabular-nums text-xs">
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="h-3 w-3 text-muted-foreground" />
                        {vid.commentsCount.toLocaleString()}
                      </span>
                    </TableCell>
                    <TableCell className="tabular-nums text-xs">
                      {formatWatchDuration(vid.trackedWatchSeconds)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button asChild variant="ghost" size="sm" className="h-7 gap-1 text-xs">
                        <Link href={`/studio/videos/${vid.publicId}`}>
                          <BarChart3 className="h-3.5 w-3.5" />
                          Performance
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
