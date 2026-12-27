import { and, desc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import {
  comments,
  subscriptions,
  videoDailyMetrics,
  videoLikes,
  videos,
} from "../drizzle/schema";
import { resolveDbHandle } from "./dbAdapter";
import { toUtcDayKey } from "./dbCore";
import { SocialError } from "./socialDb";

async function getDb() {
  return (await resolveDbHandle()).drizzle;
}

export const MAX_ALL_TIME_DAYS = 730;
export const MAX_COMPARE_VIDEOS = 5;
const D1_SAFE_IN_CHUNK_SIZE = 80;

function chunkArray<T>(items: readonly T[], size: number = D1_SAFE_IN_CHUNK_SIZE): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export type AnalyticsRange = "7d" | "30d" | "90d" | "all";
export type AnalyticsGranularity = "day" | "week";

export interface VideoAnalyticsSummaryMeta {
  publicId: string;
  title: string;
  thumbnailUrl: string | null;
  visibility: "public" | "unlisted" | "private";
  status: "processing" | "ready" | "blocked";
  durationSeconds: number;
  createdAt: Date;
}

export interface VideoPerformanceTrendPoint {
  bucketKey: string;
  label: string;
  views: number;
  watchSeconds: number;
  likes: number;
  comments: number;
}

export interface VideoPerformanceAnalytics {
  video: VideoAnalyticsSummaryMeta;
  range: AnalyticsRange;
  granularity: AnalyticsGranularity;
  startDayKey: string;
  endDayKey: string;
  trackingStartDayKey: string | null;
  lifetime: {
    views: number;
    likes: number;
    comments: number;
    topLevelComments: number;
    replyComments: number;
    trackedViews: number;
    trackedWatchSeconds: number;
    avgWatchSecondsPerTrackedView: number | null;
    likeToViewRatio: number | null;
    commentToViewRatio: number | null;
  };
  inRange: {
    views: number;
    watchSeconds: number;
    likes: number;
    comments: number;
    avgWatchSecondsPerTrackedView: number | null;
    likeToViewRatio: number | null;
    commentToViewRatio: number | null;
  };
  series: VideoPerformanceTrendPoint[];
}

export interface VideoComparisonEntry {
  video: VideoAnalyticsSummaryMeta;
  trackingStartDayKey: string | null;
  lifetime: VideoPerformanceAnalytics["lifetime"];
  inRange: VideoPerformanceAnalytics["inRange"];
}

export interface VideoComparisonTrendPoint {
  bucketKey: string;
  label: string;
  byVideo: Record<
    string,
    {
      views: number;
      watchSeconds: number;
      likes: number;
      comments: number;
    }
  >;
}

export interface VideoComparisonAnalytics {
  range: AnalyticsRange;
  granularity: AnalyticsGranularity;
  startDayKey: string;
  endDayKey: string;
  videos: VideoComparisonEntry[];
  series: VideoComparisonTrendPoint[];
}

export function computeSafeRatio(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  const value = numerator / denominator;
  return Number.isFinite(value) ? value : null;
}

export function computeAvgTrackedWatchSeconds(
  trackedWatchSeconds: number,
  trackedViews: number
): number | null {
  if (
    !Number.isFinite(trackedWatchSeconds) ||
    !Number.isFinite(trackedViews) ||
    trackedViews <= 0
  ) {
    return null;
  }
  const avg = Math.round(trackedWatchSeconds / trackedViews);
  return Number.isFinite(avg) ? avg : null;
}

export interface AnalyticsTrendPoint {
  bucketKey: string;
  label: string;
  views: number;
  watchSeconds: number;
  likes: number;
  comments: number;
  newSubscribers: number;
}

export interface CreatorTopVideoItem {
  publicId: string;
  title: string;
  thumbnailUrl: string | null;
  visibility: "public" | "unlisted" | "private";
  status: "processing" | "ready" | "blocked";
  durationSeconds: number;
  viewsCount: number;
  likesCount: number;
  commentsCount: number;
  trackedViewsCount: number;
  trackedWatchSeconds: number;
  createdAt: Date;
}

export interface CreatorOverviewAnalytics {
  range: AnalyticsRange;
  granularity: AnalyticsGranularity;
  startDayKey: string;
  endDayKey: string;
  trackingStartDayKey: string | null;
  totalVideos: number;
  publicVideos: number;
  lifetime: {
    views: number;
    likes: number;
    comments: number;
    subscribers: number;
    trackedViews: number;
    trackedWatchSeconds: number;
  };
  inRange: {
    views: number;
    likes: number;
    comments: number;
    newSubscribers: number;
    watchSeconds: number;
  };
  series: AnalyticsTrendPoint[];
  topVideos: CreatorTopVideoItem[];
}

export function addUtcDays(dayKey: string, deltaDays: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  return toUtcDayKey(dt);
}

export function toUtcWeekKey(dayKey: string): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  const mondayOffset = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - mondayOffset);
  return toUtcDayKey(dt);
}

function enumerateBucketKeys(
  startDayKey: string,
  endDayKey: string,
  granularity: AnalyticsGranularity
): string[] {
  const keys: string[] = [];
  if (startDayKey > endDayKey) return keys;

  if (granularity === "day") {
    let cursor = startDayKey;
    while (cursor <= endDayKey) {
      keys.push(cursor);
      cursor = addUtcDays(cursor, 1);
    }
    return keys;
  }

  const seen = new Set<string>();
  let cursor = toUtcWeekKey(startDayKey);
  const endWeek = toUtcWeekKey(endDayKey);
  while (cursor <= endWeek) {
    if (!seen.has(cursor)) {
      seen.add(cursor);
      keys.push(cursor);
    }
    cursor = addUtcDays(cursor, 7);
  }
  return keys;
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatBucketLabel(bucketKey: string, granularity: AnalyticsGranularity): string {
  const [, m, d] = bucketKey.split("-").map(Number);
  const monthName = MONTH_SHORT[(m ?? 1) - 1] ?? "Jan";
  return granularity === "week" ? `Wk ${monthName} ${d}` : `${monthName} ${d}`;
}

function resolveRangeWindow(
  range: AnalyticsRange,
  endDayKey: string,
  allTimeCandidateDayKeys: string[]
): { startDayKey: string; rangeStartDate: Date; rangeEndExclusiveDate: Date } {
  let startDayKey = endDayKey;
  if (range === "7d") {
    startDayKey = addUtcDays(endDayKey, -6);
  } else if (range === "30d") {
    startDayKey = addUtcDays(endDayKey, -29);
  } else if (range === "90d") {
    startDayKey = addUtcDays(endDayKey, -89);
  } else if (allTimeCandidateDayKeys.length > 0) {
    const sorted = [...allTimeCandidateDayKeys].sort();
    startDayKey = sorted[0]!;
    const maxSpanFloor = addUtcDays(endDayKey, -MAX_ALL_TIME_DAYS);
    if (startDayKey < maxSpanFloor) {
      startDayKey = maxSpanFloor;
    }
  }

  if (startDayKey > endDayKey) {
    startDayKey = endDayKey;
  }

  return {
    startDayKey,
    rangeStartDate: new Date(`${startDayKey}T00:00:00.000Z`),
    rangeEndExclusiveDate: new Date(`${addUtcDays(endDayKey, 1)}T00:00:00.000Z`),
  };
}

export async function getCreatorOverview(
  userId: number,
  options: { range?: AnalyticsRange; granularity?: AnalyticsGranularity } = {},
  now: Date = new Date()
): Promise<CreatorOverviewAnalytics> {
  const range: AnalyticsRange = options.range ?? "30d";
  const granularity: AnalyticsGranularity = options.granularity ?? "day";
  const endDayKey = toUtcDayKey(now);

  const db = await getDb();

  const creatorVideos = await db
    .select({
      id: videos.id,
      publicId: videos.publicId,
      title: videos.title,
      thumbnailUrl: videos.thumbnailUrl,
      visibility: videos.visibility,
      status: videos.status,
      durationSeconds: videos.durationSeconds,
      viewsCount: videos.viewsCount,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .where(eq(videos.userId, userId))
    .orderBy(desc(videos.viewsCount), desc(videos.createdAt));

  const videoIds = creatorVideos.map((v) => v.id);
  const totalVideos = creatorVideos.length;
  const publicVideos = creatorVideos.filter((v) => v.visibility === "public").length;
  const lifetimeViews = creatorVideos.reduce((sum, v) => sum + v.viewsCount, 0);

  const [subCountRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(subscriptions)
    .where(eq(subscriptions.channelUserId, userId));
  const lifetimeSubscribers = subCountRow?.count ?? 0;

  let lifetimeLikes = 0;
  let lifetimeComments = 0;
  let lifetimeTrackedViews = 0;
  let lifetimeTrackedWatchSeconds = 0;
  let trackingStartDayKey: string | null = null;

  if (videoIds.length > 0) {
    for (const idChunk of chunkArray(videoIds)) {
      const [likeTotalRow] = await db
        .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
        .from(videoLikes)
        .where(and(inArray(videoLikes.videoId, idChunk), eq(videoLikes.value, 1)));
      lifetimeLikes += likeTotalRow?.count ?? 0;

      const [commentTotalRow] = await db
        .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
        .from(comments)
        .where(inArray(comments.videoId, idChunk));
      lifetimeComments += commentTotalRow?.count ?? 0;

      const [metricTotalRow] = await db
        .select({
          viewsSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.viewsCount}), 0)`.mapWith(Number),
          watchSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.watchSeconds}), 0)`.mapWith(Number),
          minDay: sql<string | null>`MIN(${videoDailyMetrics.dayKey})`,
        })
        .from(videoDailyMetrics)
        .where(inArray(videoDailyMetrics.videoId, idChunk));
      lifetimeTrackedViews += metricTotalRow?.viewsSum ?? 0;
      lifetimeTrackedWatchSeconds += metricTotalRow?.watchSum ?? 0;
      if (
        metricTotalRow?.minDay &&
        (!trackingStartDayKey || metricTotalRow.minDay < trackingStartDayKey)
      ) {
        trackingStartDayKey = metricTotalRow.minDay;
      }
    }
  }

  let startDayKey = endDayKey;
  if (range === "7d") {
    startDayKey = addUtcDays(endDayKey, -6);
  } else if (range === "30d") {
    startDayKey = addUtcDays(endDayKey, -29);
  } else if (range === "90d") {
    startDayKey = addUtcDays(endDayKey, -89);
  } else {
    // "all": anchor at earliest real creator event day (or today if brand new channel)
    const candidates: string[] = [];
    for (const v of creatorVideos) {
      candidates.push(toUtcDayKey(v.createdAt));
    }
    if (trackingStartDayKey) {
      candidates.push(trackingStartDayKey);
    }
    const [earliestSubRow] = await db
      .select({ minAt: sql<number | null>`MIN(${subscriptions.createdAt})` })
      .from(subscriptions)
      .where(eq(subscriptions.channelUserId, userId));
    if (earliestSubRow?.minAt) {
      candidates.push(toUtcDayKey(new Date(earliestSubRow.minAt)));
    }
    if (candidates.length > 0) {
      candidates.sort();
      startDayKey = candidates[0]!;
      // Bound extremely old synthetic dates to 730 days for daily chart responsiveness
      const maxSpanFloor = addUtcDays(endDayKey, -730);
      if (startDayKey < maxSpanFloor) {
        startDayKey = maxSpanFloor;
      }
    }
  }

  if (startDayKey > endDayKey) {
    startDayKey = endDayKey;
  }

  const rangeStartDate = new Date(`${startDayKey}T00:00:00.000Z`);
  const rangeEndExclusiveDate = new Date(`${addUtcDays(endDayKey, 1)}T00:00:00.000Z`);

  const bucketKeys = enumerateBucketKeys(startDayKey, endDayKey, granularity);
  const bucketMap = new Map<string, AnalyticsTrendPoint>();
  for (const key of bucketKeys) {
    bucketMap.set(key, {
      bucketKey: key,
      label: formatBucketLabel(key, granularity),
      views: 0,
      watchSeconds: 0,
      likes: 0,
      comments: 0,
      newSubscribers: 0,
    });
  }

  const resolveBucketKey = (dayKey: string): string =>
    granularity === "week" ? toUtcWeekKey(dayKey) : dayKey;

  let rangeViews = 0;
  let rangeWatchSeconds = 0;
  let rangeLikes = 0;
  let rangeComments = 0;
  let rangeNewSubscribers = 0;

  if (videoIds.length > 0) {
    for (const idChunk of chunkArray(videoIds)) {
      const metricRows = await db
        .select({
          dayKey: videoDailyMetrics.dayKey,
          viewsCount: sql<number>`SUM(${videoDailyMetrics.viewsCount})`.mapWith(Number),
          watchSeconds: sql<number>`SUM(${videoDailyMetrics.watchSeconds})`.mapWith(Number),
        })
        .from(videoDailyMetrics)
        .where(
          and(
            inArray(videoDailyMetrics.videoId, idChunk),
            gte(videoDailyMetrics.dayKey, startDayKey),
            lte(videoDailyMetrics.dayKey, endDayKey)
          )
        )
        .groupBy(videoDailyMetrics.dayKey);

      for (const row of metricRows) {
        rangeViews += row.viewsCount;
        rangeWatchSeconds += row.watchSeconds;
        const point = bucketMap.get(resolveBucketKey(row.dayKey));
        if (point) {
          point.views += row.viewsCount;
          point.watchSeconds += row.watchSeconds;
        }
      }

      const likeRows = await db
        .select({ createdAt: videoLikes.createdAt })
        .from(videoLikes)
        .where(
          and(
            inArray(videoLikes.videoId, idChunk),
            eq(videoLikes.value, 1),
            gte(videoLikes.createdAt, rangeStartDate),
            lt(videoLikes.createdAt, rangeEndExclusiveDate)
          )
        );

      for (const row of likeRows) {
        rangeLikes += 1;
        const point = bucketMap.get(resolveBucketKey(toUtcDayKey(row.createdAt)));
        if (point) {
          point.likes += 1;
        }
      }

      const commentRows = await db
        .select({ createdAt: comments.createdAt })
        .from(comments)
        .where(
          and(
            inArray(comments.videoId, idChunk),
            gte(comments.createdAt, rangeStartDate),
            lt(comments.createdAt, rangeEndExclusiveDate)
          )
        );

      for (const row of commentRows) {
        rangeComments += 1;
        const point = bucketMap.get(resolveBucketKey(toUtcDayKey(row.createdAt)));
        if (point) {
          point.comments += 1;
        }
      }
    }
  }

  const subRows = await db
    .select({ createdAt: subscriptions.createdAt })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.channelUserId, userId),
        gte(subscriptions.createdAt, rangeStartDate),
        lt(subscriptions.createdAt, rangeEndExclusiveDate)
      )
    );

  for (const row of subRows) {
    rangeNewSubscribers += 1;
    const point = bucketMap.get(resolveBucketKey(toUtcDayKey(row.createdAt)));
    if (point) {
      point.newSubscribers += 1;
    }
  }

  // Top videos (up to 10) with grouped likes/comments/tracked metrics
  const topVideoBase = creatorVideos.slice(0, 10);
  const topIds = topVideoBase.map((v) => v.id);

  const likesByVideo = new Map<number, number>();
  const commentsByVideo = new Map<number, number>();
  const metricsByVideo = new Map<number, { views: number; watchSeconds: number }>();

  if (topIds.length > 0) {
    const [likeGroups, commentGroups, metricGroups] = await Promise.all([
      db
        .select({
          videoId: videoLikes.videoId,
          count: sql<number>`COUNT(*)`.mapWith(Number),
        })
        .from(videoLikes)
        .where(and(inArray(videoLikes.videoId, topIds), eq(videoLikes.value, 1)))
        .groupBy(videoLikes.videoId),
      db
        .select({
          videoId: comments.videoId,
          count: sql<number>`COUNT(*)`.mapWith(Number),
        })
        .from(comments)
        .where(inArray(comments.videoId, topIds))
        .groupBy(comments.videoId),
      db
        .select({
          videoId: videoDailyMetrics.videoId,
          views: sql<number>`COALESCE(SUM(${videoDailyMetrics.viewsCount}), 0)`.mapWith(Number),
          watchSeconds: sql<number>`COALESCE(SUM(${videoDailyMetrics.watchSeconds}), 0)`.mapWith(
            Number
          ),
        })
        .from(videoDailyMetrics)
        .where(inArray(videoDailyMetrics.videoId, topIds))
        .groupBy(videoDailyMetrics.videoId),
    ]);

    for (const r of likeGroups) likesByVideo.set(r.videoId, r.count);
    for (const r of commentGroups) commentsByVideo.set(r.videoId, r.count);
    for (const r of metricGroups) {
      metricsByVideo.set(r.videoId, { views: r.views, watchSeconds: r.watchSeconds });
    }
  }

  const topVideos: CreatorTopVideoItem[] = topVideoBase.map((v) => {
    const m = metricsByVideo.get(v.id);
    return {
      publicId: v.publicId,
      title: v.title,
      thumbnailUrl: v.thumbnailUrl,
      visibility: v.visibility,
      status: v.status,
      durationSeconds: v.durationSeconds,
      viewsCount: v.viewsCount,
      likesCount: likesByVideo.get(v.id) ?? 0,
      commentsCount: commentsByVideo.get(v.id) ?? 0,
      trackedViewsCount: m?.views ?? 0,
      trackedWatchSeconds: m?.watchSeconds ?? 0,
      createdAt: v.createdAt,
    };
  });

  return {
    range,
    granularity,
    startDayKey,
    endDayKey,
    trackingStartDayKey,
    totalVideos,
    publicVideos,
    lifetime: {
      views: lifetimeViews,
      likes: lifetimeLikes,
      comments: lifetimeComments,
      subscribers: lifetimeSubscribers,
      trackedViews: lifetimeTrackedViews,
      trackedWatchSeconds: lifetimeTrackedWatchSeconds,
    },
    inRange: {
      views: rangeViews,
      likes: rangeLikes,
      comments: rangeComments,
      newSubscribers: rangeNewSubscribers,
      watchSeconds: rangeWatchSeconds,
    },
    series: Array.from(bucketMap.values()),
    topVideos,
  };
}

export async function getVideoPerformance(
  userId: number,
  publicId: string,
  options: { range?: AnalyticsRange; granularity?: AnalyticsGranularity } = {},
  now: Date = new Date()
): Promise<VideoPerformanceAnalytics> {
  const range: AnalyticsRange = options.range ?? "30d";
  const granularity: AnalyticsGranularity = options.granularity ?? "day";
  const endDayKey = toUtcDayKey(now);

  const db = await getDb();
  const [video] = await db
    .select({
      id: videos.id,
      publicId: videos.publicId,
      userId: videos.userId,
      title: videos.title,
      thumbnailUrl: videos.thumbnailUrl,
      visibility: videos.visibility,
      status: videos.status,
      durationSeconds: videos.durationSeconds,
      viewsCount: videos.viewsCount,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .where(eq(videos.publicId, publicId))
    .limit(1);

  if (!video) {
    throw new SocialError("NOT_FOUND", "Video not found.");
  }
  if (video.userId !== userId) {
    throw new SocialError("FORBIDDEN", "You do not have permission to view video analytics.");
  }

  const [likeTotalRow, commentTotalRow, metricTotalRow] = await Promise.all([
    db
      .select({
        count: sql<number>`COUNT(*)`.mapWith(Number),
        minAt: sql<number | null>`MIN(${videoLikes.createdAt})`,
      })
      .from(videoLikes)
      .where(and(eq(videoLikes.videoId, video.id), eq(videoLikes.value, 1)))
      .then((rows) => rows[0]),
    db
      .select({
        total: sql<number>`COUNT(*)`.mapWith(Number),
        topLevel: sql<number>`COALESCE(SUM(CASE WHEN ${comments.parentId} IS NULL THEN 1 ELSE 0 END), 0)`.mapWith(
          Number
        ),
        replies: sql<number>`COALESCE(SUM(CASE WHEN ${comments.parentId} IS NOT NULL THEN 1 ELSE 0 END), 0)`.mapWith(
          Number
        ),
        minAt: sql<number | null>`MIN(${comments.createdAt})`,
      })
      .from(comments)
      .where(eq(comments.videoId, video.id))
      .then((rows) => rows[0]),
    db
      .select({
        viewsSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.viewsCount}), 0)`.mapWith(Number),
        watchSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.watchSeconds}), 0)`.mapWith(Number),
        minDay: sql<string | null>`MIN(${videoDailyMetrics.dayKey})`,
      })
      .from(videoDailyMetrics)
      .where(eq(videoDailyMetrics.videoId, video.id))
      .then((rows) => rows[0]),
  ]);

  const lifetimeLikes = likeTotalRow?.count ?? 0;
  const lifetimeComments = commentTotalRow?.total ?? 0;
  const topLevelComments = commentTotalRow?.topLevel ?? 0;
  const replyComments = commentTotalRow?.replies ?? 0;
  const lifetimeTrackedViews = metricTotalRow?.viewsSum ?? 0;
  const lifetimeTrackedWatchSeconds = metricTotalRow?.watchSum ?? 0;
  const trackingStartDayKey = metricTotalRow?.minDay ?? null;

  const candidates: string[] = [toUtcDayKey(video.createdAt)];
  if (trackingStartDayKey) candidates.push(trackingStartDayKey);
  if (likeTotalRow?.minAt) candidates.push(toUtcDayKey(new Date(likeTotalRow.minAt)));
  if (commentTotalRow?.minAt) candidates.push(toUtcDayKey(new Date(commentTotalRow.minAt)));

  const { startDayKey, rangeStartDate, rangeEndExclusiveDate } = resolveRangeWindow(
    range,
    endDayKey,
    candidates
  );

  const bucketKeys = enumerateBucketKeys(startDayKey, endDayKey, granularity);
  const bucketMap = new Map<string, VideoPerformanceTrendPoint>();
  for (const key of bucketKeys) {
    bucketMap.set(key, {
      bucketKey: key,
      label: formatBucketLabel(key, granularity),
      views: 0,
      watchSeconds: 0,
      likes: 0,
      comments: 0,
    });
  }

  const resolveBucketKey = (dayKey: string): string =>
    granularity === "week" ? toUtcWeekKey(dayKey) : dayKey;

  const [metricRows, likeRows, commentRows] = await Promise.all([
    db
      .select({
        dayKey: videoDailyMetrics.dayKey,
        viewsCount: videoDailyMetrics.viewsCount,
        watchSeconds: videoDailyMetrics.watchSeconds,
      })
      .from(videoDailyMetrics)
      .where(
        and(
          eq(videoDailyMetrics.videoId, video.id),
          gte(videoDailyMetrics.dayKey, startDayKey),
          lte(videoDailyMetrics.dayKey, endDayKey)
        )
      ),
    db
      .select({ createdAt: videoLikes.createdAt })
      .from(videoLikes)
      .where(
        and(
          eq(videoLikes.videoId, video.id),
          eq(videoLikes.value, 1),
          gte(videoLikes.createdAt, rangeStartDate),
          lt(videoLikes.createdAt, rangeEndExclusiveDate)
        )
      ),
    db
      .select({ createdAt: comments.createdAt })
      .from(comments)
      .where(
        and(
          eq(comments.videoId, video.id),
          gte(comments.createdAt, rangeStartDate),
          lt(comments.createdAt, rangeEndExclusiveDate)
        )
      ),
  ]);

  let inRangeViews = 0;
  let inRangeWatchSeconds = 0;
  for (const row of metricRows) {
    inRangeViews += row.viewsCount;
    inRangeWatchSeconds += row.watchSeconds;
    const pt = bucketMap.get(resolveBucketKey(row.dayKey));
    if (pt) {
      pt.views += row.viewsCount;
      pt.watchSeconds += row.watchSeconds;
    }
  }

  let inRangeLikes = 0;
  for (const row of likeRows) {
    inRangeLikes += 1;
    const pt = bucketMap.get(resolveBucketKey(toUtcDayKey(row.createdAt)));
    if (pt) pt.likes += 1;
  }

  let inRangeComments = 0;
  for (const row of commentRows) {
    inRangeComments += 1;
    const pt = bucketMap.get(resolveBucketKey(toUtcDayKey(row.createdAt)));
    if (pt) pt.comments += 1;
  }

  return {
    video: {
      publicId: video.publicId,
      title: video.title,
      thumbnailUrl: video.thumbnailUrl,
      visibility: video.visibility,
      status: video.status,
      durationSeconds: video.durationSeconds,
      createdAt: video.createdAt,
    },
    range,
    granularity,
    startDayKey,
    endDayKey,
    trackingStartDayKey,
    lifetime: {
      views: video.viewsCount,
      likes: lifetimeLikes,
      comments: lifetimeComments,
      topLevelComments,
      replyComments,
      trackedViews: lifetimeTrackedViews,
      trackedWatchSeconds: lifetimeTrackedWatchSeconds,
      avgWatchSecondsPerTrackedView: computeAvgTrackedWatchSeconds(
        lifetimeTrackedWatchSeconds,
        lifetimeTrackedViews
      ),
      likeToViewRatio: computeSafeRatio(lifetimeLikes, video.viewsCount),
      commentToViewRatio: computeSafeRatio(lifetimeComments, video.viewsCount),
    },
    inRange: {
      views: inRangeViews,
      watchSeconds: inRangeWatchSeconds,
      likes: inRangeLikes,
      comments: inRangeComments,
      avgWatchSecondsPerTrackedView: computeAvgTrackedWatchSeconds(
        inRangeWatchSeconds,
        inRangeViews
      ),
      likeToViewRatio: computeSafeRatio(inRangeLikes, inRangeViews),
      commentToViewRatio: computeSafeRatio(inRangeComments, inRangeViews),
    },
    series: Array.from(bucketMap.values()),
  };
}

export async function compareVideos(
  userId: number,
  publicIds: string[],
  options: { range?: AnalyticsRange; granularity?: AnalyticsGranularity } = {},
  now: Date = new Date()
): Promise<VideoComparisonAnalytics> {
  const uniquePublicIds = Array.from(
    new Set(publicIds.map((id) => id.trim()).filter((id) => id.length > 0))
  ).slice(0, MAX_COMPARE_VIDEOS);

  if (uniquePublicIds.length === 0) {
    throw new SocialError("BAD_REQUEST", "Select at least one video to compare.");
  }

  const range: AnalyticsRange = options.range ?? "30d";
  const granularity: AnalyticsGranularity = options.granularity ?? "day";
  const endDayKey = toUtcDayKey(now);

  const db = await getDb();
  const foundRows = await db
    .select({
      id: videos.id,
      publicId: videos.publicId,
      userId: videos.userId,
      title: videos.title,
      thumbnailUrl: videos.thumbnailUrl,
      visibility: videos.visibility,
      status: videos.status,
      durationSeconds: videos.durationSeconds,
      viewsCount: videos.viewsCount,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .where(inArray(videos.publicId, uniquePublicIds));

  // Enforce ownership before missing checks or reject cleanly without leaking foreign video metadata.
  if (foundRows.some((row) => row.userId !== userId)) {
    throw new SocialError(
      "FORBIDDEN",
      "You do not have permission to view analytics for one or more requested videos."
    );
  }

  if (foundRows.length !== uniquePublicIds.length) {
    throw new SocialError("NOT_FOUND", "One or more requested videos were not found.");
  }

  const rowByPublicId = new Map(foundRows.map((row) => [row.publicId, row]));
  const orderedVideos = uniquePublicIds.map((pid) => rowByPublicId.get(pid)!);
  const videoIds = orderedVideos.map((v) => v.id);
  const publicIdByVideoId = new Map(orderedVideos.map((v) => [v.id, v.publicId]));

  // Batched lifetime aggregates across all selected videos
  const [likeGroups, commentGroups, metricGroups] = await Promise.all([
    db
      .select({
        videoId: videoLikes.videoId,
        count: sql<number>`COUNT(*)`.mapWith(Number),
        minAt: sql<number | null>`MIN(${videoLikes.createdAt})`,
      })
      .from(videoLikes)
      .where(and(inArray(videoLikes.videoId, videoIds), eq(videoLikes.value, 1)))
      .groupBy(videoLikes.videoId),
    db
      .select({
        videoId: comments.videoId,
        total: sql<number>`COUNT(*)`.mapWith(Number),
        topLevel: sql<number>`COALESCE(SUM(CASE WHEN ${comments.parentId} IS NULL THEN 1 ELSE 0 END), 0)`.mapWith(
          Number
        ),
        replies: sql<number>`COALESCE(SUM(CASE WHEN ${comments.parentId} IS NOT NULL THEN 1 ELSE 0 END), 0)`.mapWith(
          Number
        ),
        minAt: sql<number | null>`MIN(${comments.createdAt})`,
      })
      .from(comments)
      .where(inArray(comments.videoId, videoIds))
      .groupBy(comments.videoId),
    db
      .select({
        videoId: videoDailyMetrics.videoId,
        viewsSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.viewsCount}), 0)`.mapWith(Number),
        watchSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.watchSeconds}), 0)`.mapWith(Number),
        minDay: sql<string | null>`MIN(${videoDailyMetrics.dayKey})`,
      })
      .from(videoDailyMetrics)
      .where(inArray(videoDailyMetrics.videoId, videoIds))
      .groupBy(videoDailyMetrics.videoId),
  ]);

  const candidates: string[] = orderedVideos.map((v) => toUtcDayKey(v.createdAt));
  for (const r of likeGroups) {
    if (r.minAt) candidates.push(toUtcDayKey(new Date(r.minAt)));
  }
  for (const r of commentGroups) {
    if (r.minAt) candidates.push(toUtcDayKey(new Date(r.minAt)));
  }
  for (const r of metricGroups) {
    if (r.minDay) candidates.push(r.minDay);
  }

  const { startDayKey, rangeStartDate, rangeEndExclusiveDate } = resolveRangeWindow(
    range,
    endDayKey,
    candidates
  );

  const bucketKeys = enumerateBucketKeys(startDayKey, endDayKey, granularity);
  const seriesMap = new Map<string, VideoComparisonTrendPoint>();
  for (const key of bucketKeys) {
    const byVideo: VideoComparisonTrendPoint["byVideo"] = {};
    for (const pid of uniquePublicIds) {
      byVideo[pid] = { views: 0, watchSeconds: 0, likes: 0, comments: 0 };
    }
    seriesMap.set(key, {
      bucketKey: key,
      label: formatBucketLabel(key, granularity),
      byVideo,
    });
  }

  const resolveBucketKey = (dayKey: string): string =>
    granularity === "week" ? toUtcWeekKey(dayKey) : dayKey;

  // Batched in-range queries across all selected videos
  const [rangeMetricRows, rangeLikeRows, rangeCommentRows] = await Promise.all([
    db
      .select({
        videoId: videoDailyMetrics.videoId,
        dayKey: videoDailyMetrics.dayKey,
        viewsCount: videoDailyMetrics.viewsCount,
        watchSeconds: videoDailyMetrics.watchSeconds,
      })
      .from(videoDailyMetrics)
      .where(
        and(
          inArray(videoDailyMetrics.videoId, videoIds),
          gte(videoDailyMetrics.dayKey, startDayKey),
          lte(videoDailyMetrics.dayKey, endDayKey)
        )
      ),
    db
      .select({
        videoId: videoLikes.videoId,
        createdAt: videoLikes.createdAt,
      })
      .from(videoLikes)
      .where(
        and(
          inArray(videoLikes.videoId, videoIds),
          eq(videoLikes.value, 1),
          gte(videoLikes.createdAt, rangeStartDate),
          lt(videoLikes.createdAt, rangeEndExclusiveDate)
        )
      ),
    db
      .select({
        videoId: comments.videoId,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .where(
        and(
          inArray(comments.videoId, videoIds),
          gte(comments.createdAt, rangeStartDate),
          lt(comments.createdAt, rangeEndExclusiveDate)
        )
      ),
  ]);

  const inRangeTotalsByPid = new Map<
    string,
    { views: number; watchSeconds: number; likes: number; comments: number }
  >();
  for (const pid of uniquePublicIds) {
    inRangeTotalsByPid.set(pid, { views: 0, watchSeconds: 0, likes: 0, comments: 0 });
  }

  for (const row of rangeMetricRows) {
    const pid = publicIdByVideoId.get(row.videoId);
    if (!pid) continue;
    const totals = inRangeTotalsByPid.get(pid)!;
    totals.views += row.viewsCount;
    totals.watchSeconds += row.watchSeconds;
    const bucket = seriesMap.get(resolveBucketKey(row.dayKey))?.byVideo[pid];
    if (bucket) {
      bucket.views += row.viewsCount;
      bucket.watchSeconds += row.watchSeconds;
    }
  }

  for (const row of rangeLikeRows) {
    const pid = publicIdByVideoId.get(row.videoId);
    if (!pid) continue;
    inRangeTotalsByPid.get(pid)!.likes += 1;
    const bucket = seriesMap.get(resolveBucketKey(toUtcDayKey(row.createdAt)))?.byVideo[pid];
    if (bucket) bucket.likes += 1;
  }

  for (const row of rangeCommentRows) {
    const pid = publicIdByVideoId.get(row.videoId);
    if (!pid) continue;
    inRangeTotalsByPid.get(pid)!.comments += 1;
    const bucket = seriesMap.get(resolveBucketKey(toUtcDayKey(row.createdAt)))?.byVideo[pid];
    if (bucket) bucket.comments += 1;
  }

  const lifetimeLikesMap = new Map(likeGroups.map((r) => [r.videoId, r.count]));
  const lifetimeCommentsMap = new Map(
    commentGroups.map((r) => [
      r.videoId,
      { total: r.total, topLevel: r.topLevel, replies: r.replies },
    ])
  );
  const lifetimeMetricsMap = new Map(
    metricGroups.map((r) => [
      r.videoId,
      { views: r.viewsSum, watchSeconds: r.watchSum, minDay: r.minDay },
    ])
  );

  const comparisonVideos: VideoComparisonEntry[] = orderedVideos.map((v) => {
    const ltLikes = lifetimeLikesMap.get(v.id) ?? 0;
    const ltComments = lifetimeCommentsMap.get(v.id) ?? {
      total: 0,
      topLevel: 0,
      replies: 0,
    };
    const ltMetric = lifetimeMetricsMap.get(v.id) ?? {
      views: 0,
      watchSeconds: 0,
      minDay: null,
    };
    const ir = inRangeTotalsByPid.get(v.publicId)!;

    return {
      video: {
        publicId: v.publicId,
        title: v.title,
        thumbnailUrl: v.thumbnailUrl,
        visibility: v.visibility,
        status: v.status,
        durationSeconds: v.durationSeconds,
        createdAt: v.createdAt,
      },
      trackingStartDayKey: ltMetric.minDay ?? null,
      lifetime: {
        views: v.viewsCount,
        likes: ltLikes,
        comments: ltComments.total,
        topLevelComments: ltComments.topLevel,
        replyComments: ltComments.replies,
        trackedViews: ltMetric.views,
        trackedWatchSeconds: ltMetric.watchSeconds,
        avgWatchSecondsPerTrackedView: computeAvgTrackedWatchSeconds(
          ltMetric.watchSeconds,
          ltMetric.views
        ),
        likeToViewRatio: computeSafeRatio(ltLikes, v.viewsCount),
        commentToViewRatio: computeSafeRatio(ltComments.total, v.viewsCount),
      },
      inRange: {
        views: ir.views,
        watchSeconds: ir.watchSeconds,
        likes: ir.likes,
        comments: ir.comments,
        avgWatchSecondsPerTrackedView: computeAvgTrackedWatchSeconds(ir.watchSeconds, ir.views),
        likeToViewRatio: computeSafeRatio(ir.likes, ir.views),
        commentToViewRatio: computeSafeRatio(ir.comments, ir.views),
      },
    };
  });

  return {
    range,
    granularity,
    startDayKey,
    endDayKey,
    videos: comparisonVideos,
    series: Array.from(seriesMap.values()),
  };
}
