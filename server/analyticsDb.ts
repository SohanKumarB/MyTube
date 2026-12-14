import { and, desc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import {
  comments,
  subscriptions,
  videoDailyMetrics,
  videoLikes,
  videos,
} from "../drizzle/schema";
import { getDb, toUtcDayKey } from "./db";

export type AnalyticsRange = "7d" | "30d" | "90d" | "all";
export type AnalyticsGranularity = "day" | "week";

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
    const [likeTotalRow] = await db
      .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
      .from(videoLikes)
      .where(and(inArray(videoLikes.videoId, videoIds), eq(videoLikes.value, 1)));
    lifetimeLikes = likeTotalRow?.count ?? 0;

    const [commentTotalRow] = await db
      .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
      .from(comments)
      .where(inArray(comments.videoId, videoIds));
    lifetimeComments = commentTotalRow?.count ?? 0;

    const [metricTotalRow] = await db
      .select({
        viewsSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.viewsCount}), 0)`.mapWith(Number),
        watchSum: sql<number>`COALESCE(SUM(${videoDailyMetrics.watchSeconds}), 0)`.mapWith(Number),
        minDay: sql<string | null>`MIN(${videoDailyMetrics.dayKey})`,
      })
      .from(videoDailyMetrics)
      .where(inArray(videoDailyMetrics.videoId, videoIds));
    lifetimeTrackedViews = metricTotalRow?.viewsSum ?? 0;
    lifetimeTrackedWatchSeconds = metricTotalRow?.watchSum ?? 0;
    trackingStartDayKey = metricTotalRow?.minDay ?? null;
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
    const metricRows = await db
      .select({
        dayKey: videoDailyMetrics.dayKey,
        viewsCount: sql<number>`SUM(${videoDailyMetrics.viewsCount})`.mapWith(Number),
        watchSeconds: sql<number>`SUM(${videoDailyMetrics.watchSeconds})`.mapWith(Number),
      })
      .from(videoDailyMetrics)
      .where(
        and(
          inArray(videoDailyMetrics.videoId, videoIds),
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
          inArray(videoLikes.videoId, videoIds),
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
          inArray(comments.videoId, videoIds),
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
