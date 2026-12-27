import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  channels,
  moderationAuditLogs,
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  users,
  videoReports,
  videos,
  type ModerationAuditAction,
  type ModerationAuditTargetType,
  type ReportCategory,
  type ReportStatus,
} from "../drizzle/schema";
import { resolveDbHandle, type AppDrizzleDb } from "./dbAdapter";
import { escapeSqlLikePattern } from "./dbCore";
import type { AdminReportListItem } from "./reportDb";

async function getDb() {
  return (await resolveDbHandle()).drizzle;
}

export const MIN_MODERATION_REASON_LENGTH = 3;
export const MAX_MODERATION_REASON_LENGTH = 1000;

export type VideoVisibility = "public" | "unlisted" | "private";
export type VideoStatus = "processing" | "ready" | "blocked";

export class AdminError extends Error {
  readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT";
  constructor(
    code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT",
    message: string
  ) {
    super(message);
    this.code = code;
  }
}

export function normalizeModerationReason(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length < MIN_MODERATION_REASON_LENGTH) {
    throw new AdminError(
      "BAD_REQUEST",
      `Moderation reason must be at least ${MIN_MODERATION_REASON_LENGTH} characters.`
    );
  }
  if (trimmed.length > MAX_MODERATION_REASON_LENGTH) {
    throw new AdminError(
      "BAD_REQUEST",
      `Moderation reason cannot exceed ${MAX_MODERATION_REASON_LENGTH} characters.`
    );
  }
  return trimmed;
}

export interface RecentModerationActivityItem {
  id: number;
  targetType: ModerationAuditTargetType;
  action: ModerationAuditAction;
  reportPublicId: string | null;
  videoPublicId: string | null;
  videoTitleSnapshot: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: Date;
  actor: {
    userId: number;
    name: string | null;
    role: "user" | "admin";
  } | null;
}

export interface ModerationOverviewResult {
  counts: {
    pending: number;
    reviewing: number;
    resolved: number;
    dismissed: number;
    blockedVideos: number;
  };
  recentActivity: RecentModerationActivityItem[];
}

export interface VideoModerationHistoryEntry {
  id: number;
  targetType: ModerationAuditTargetType;
  action: ModerationAuditAction;
  reportPublicId: string | null;
  videoPublicId: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: Date;
  actor: {
    userId: number;
    name: string | null;
    role: "user" | "admin";
  } | null;
}

export interface VideoModerationTargetResult {
  videoPublicId: string;
  videoExists: boolean;
  titleSnapshot: string;
  status: VideoStatus | null;
  visibility: VideoVisibility | null;
  createdAt: Date | null;
  owner: {
    userId: number;
    name: string | null;
    channelHandle: string | null;
    channelDisplayName: string | null;
  } | null;
  reportCounts: {
    total: number;
    pending: number;
    reviewing: number;
    resolved: number;
    dismissed: number;
  };
  history: VideoModerationHistoryEntry[];
}

export async function getModerationOverview(): Promise<ModerationOverviewResult> {
  const db = await getDb();

  const [reportGroups, blockedRow, recentRows] = await Promise.all([
    db
      .select({
        status: videoReports.status,
        count: sql<number>`COUNT(*)`.mapWith(Number),
      })
      .from(videoReports)
      .groupBy(videoReports.status),
    db
      .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
      .from(videos)
      .where(eq(videos.status, "blocked"))
      .limit(1)
      .then((rows) => rows[0]),
    db
      .select({
        id: moderationAuditLogs.id,
        targetType: moderationAuditLogs.targetType,
        action: moderationAuditLogs.action,
        reportPublicId: moderationAuditLogs.reportPublicId,
        videoPublicId: moderationAuditLogs.videoPublicId,
        fromStatus: moderationAuditLogs.fromStatus,
        toStatus: moderationAuditLogs.toStatus,
        note: moderationAuditLogs.note,
        createdAt: moderationAuditLogs.createdAt,
        actorUserId: users.id,
        actorName: users.name,
        actorRole: users.role,
        liveVideoTitle: videos.title,
        reportVideoTitle: videoReports.videoTitleSnapshot,
      })
      .from(moderationAuditLogs)
      .leftJoin(users, eq(moderationAuditLogs.actorUserId, users.id))
      .leftJoin(videos, eq(moderationAuditLogs.videoId, videos.id))
      .leftJoin(videoReports, eq(moderationAuditLogs.reportId, videoReports.id))
      .orderBy(desc(moderationAuditLogs.createdAt), desc(moderationAuditLogs.id))
      .limit(20),
  ]);

  const counts = {
    pending: 0,
    reviewing: 0,
    resolved: 0,
    dismissed: 0,
    blockedVideos: blockedRow?.count ?? 0,
  };

  for (const row of reportGroups) {
    if (row.status === "pending") counts.pending = row.count;
    else if (row.status === "reviewing") counts.reviewing = row.count;
    else if (row.status === "resolved") counts.resolved = row.count;
    else if (row.status === "dismissed") counts.dismissed = row.count;
  }

  return {
    counts,
    recentActivity: recentRows.map((r) => ({
      id: r.id,
      targetType: r.targetType,
      action: r.action,
      reportPublicId: r.reportPublicId ?? null,
      videoPublicId: r.videoPublicId ?? null,
      videoTitleSnapshot: r.liveVideoTitle ?? r.reportVideoTitle ?? null,
      fromStatus: r.fromStatus ?? null,
      toStatus: r.toStatus ?? null,
      note: r.note ?? null,
      createdAt: r.createdAt,
      actor: r.actorUserId
        ? {
            userId: r.actorUserId,
            name: r.actorName,
            role: r.actorRole ?? "user",
          }
        : null,
    })),
  };
}

export async function searchAdminReports(
  options: {
    status?: ReportStatus;
    category?: ReportCategory;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{ items: AdminReportListItem[]; hasMore: boolean; nextOffset: number | null }> {
  const limit = Math.min(Math.max(1, options.limit ?? 20), 50);
  const offset = Math.max(0, options.offset ?? 0);
  const db = await getDb();

  const conditions = [];
  if (options.status && (REPORT_STATUSES as readonly string[]).includes(options.status)) {
    conditions.push(eq(videoReports.status, options.status));
  }
  if (options.category && (REPORT_CATEGORIES as readonly string[]).includes(options.category)) {
    conditions.push(eq(videoReports.category, options.category));
  }
  const trimmedSearch = (options.search ?? "").trim();
  if (trimmedSearch.length > 0) {
    const pattern = `%${escapeSqlLikePattern(trimmedSearch)}%`;
    conditions.push(
      sql`(${videoReports.videoTitleSnapshot} LIKE ${pattern} ESCAPE '\\' OR ${videoReports.videoPublicId} LIKE ${pattern} ESCAPE '\\' OR ${videoReports.publicId} LIKE ${pattern} ESCAPE '\\')`
    );
  }

  const reporterUsers = alias(users, "reporter_users");
  const reporterChannels = alias(channels, "reporter_channels");
  const assigneeUsers = alias(users, "assignee_users");
  const reviewerUsers = alias(users, "reviewer_users");

  const rows = await db
    .select({
      publicId: videoReports.publicId,
      videoId: videoReports.videoId,
      videoPublicId: videoReports.videoPublicId,
      videoTitleSnapshot: videoReports.videoTitleSnapshot,
      liveVideoStatus: videos.status,
      liveVideoVisibility: videos.visibility,
      category: videoReports.category,
      description: videoReports.description,
      status: videoReports.status,
      resolutionNote: videoReports.resolutionNote,
      reviewedAt: videoReports.reviewedAt,
      resolvedAt: videoReports.resolvedAt,
      createdAt: videoReports.createdAt,
      updatedAt: videoReports.updatedAt,
      reporterUserId: reporterUsers.id,
      reporterName: reporterUsers.name,
      reporterHandle: reporterChannels.handle,
      assignedModeratorId: assigneeUsers.id,
      assignedModeratorName: assigneeUsers.name,
      reviewedByUserId: reviewerUsers.id,
      reviewedByName: reviewerUsers.name,
    })
    .from(videoReports)
    .leftJoin(videos, eq(videoReports.videoId, videos.id))
    .leftJoin(reporterUsers, eq(videoReports.reporterUserId, reporterUsers.id))
    .leftJoin(reporterChannels, eq(reporterUsers.id, reporterChannels.userId))
    .leftJoin(assigneeUsers, eq(videoReports.assignedModeratorId, assigneeUsers.id))
    .leftJoin(reviewerUsers, eq(videoReports.reviewedByUserId, reviewerUsers.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(videoReports.createdAt), desc(videoReports.id))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = rows.length > limit;
  const sliced = hasMore ? rows.slice(0, limit) : rows;

  const items: AdminReportListItem[] = sliced.map((r) => ({
    publicId: r.publicId,
    videoPublicId: r.videoPublicId,
    videoTitleSnapshot: r.videoTitleSnapshot,
    videoAvailable: r.videoId !== null,
    videoStatus: r.liveVideoStatus ?? null,
    videoVisibility: r.liveVideoVisibility ?? null,
    category: r.category,
    description: r.description,
    status: r.status,
    resolutionNote: r.resolutionNote,
    reporter: r.reporterUserId
      ? {
          userId: r.reporterUserId,
          name: r.reporterName,
          channelHandle: r.reporterHandle ?? null,
        }
      : null,
    assignedModerator: r.assignedModeratorId
      ? { userId: r.assignedModeratorId, name: r.assignedModeratorName }
      : null,
    reviewedBy: r.reviewedByUserId
      ? { userId: r.reviewedByUserId, name: r.reviewedByName }
      : null,
    reviewedAt: r.reviewedAt ?? null,
    resolvedAt: r.resolvedAt ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));

  return {
    items,
    hasMore,
    nextOffset: hasMore ? offset + items.length : null,
  };
}

export async function getVideoModerationHistory(
  videoPublicId: string
): Promise<VideoModerationHistoryEntry[]> {
  const db = await getDb();

  const [videoRow] = await db
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  const matchCondition = videoRow
    ? or(
        eq(moderationAuditLogs.videoPublicId, videoPublicId),
        eq(moderationAuditLogs.videoId, videoRow.id)
      )
    : eq(moderationAuditLogs.videoPublicId, videoPublicId);

  const rows = await db
    .select({
      id: moderationAuditLogs.id,
      targetType: moderationAuditLogs.targetType,
      action: moderationAuditLogs.action,
      reportPublicId: moderationAuditLogs.reportPublicId,
      videoPublicId: moderationAuditLogs.videoPublicId,
      fromStatus: moderationAuditLogs.fromStatus,
      toStatus: moderationAuditLogs.toStatus,
      note: moderationAuditLogs.note,
      createdAt: moderationAuditLogs.createdAt,
      actorUserId: users.id,
      actorName: users.name,
      actorRole: users.role,
    })
    .from(moderationAuditLogs)
    .leftJoin(users, eq(moderationAuditLogs.actorUserId, users.id))
    .where(matchCondition)
    .orderBy(asc(moderationAuditLogs.createdAt), asc(moderationAuditLogs.id));

  return rows.map((r) => ({
    id: r.id,
    targetType: r.targetType,
    action: r.action,
    reportPublicId: r.reportPublicId ?? null,
    videoPublicId: r.videoPublicId ?? null,
    fromStatus: r.fromStatus ?? null,
    toStatus: r.toStatus ?? null,
    note: r.note ?? null,
    createdAt: r.createdAt,
    actor: r.actorUserId
      ? {
          userId: r.actorUserId,
          name: r.actorName,
          role: r.actorRole ?? "user",
        }
      : null,
  }));
}

export async function getVideoModerationTarget(
  videoPublicId: string
): Promise<VideoModerationTargetResult> {
  const db = await getDb();

  const [liveVideo] = await db
    .select({
      id: videos.id,
      publicId: videos.publicId,
      title: videos.title,
      status: videos.status,
      visibility: videos.visibility,
      createdAt: videos.createdAt,
      ownerUserId: users.id,
      ownerName: users.name,
      ownerHandle: channels.handle,
      ownerDisplayName: channels.displayName,
    })
    .from(videos)
    .leftJoin(users, eq(videos.userId, users.id))
    .leftJoin(channels, eq(users.id, channels.userId))
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  const reportOwnerUsers = alias(users, "report_owner_users");
  const reportOwnerChannels = alias(channels, "report_owner_channels");

  const [reportSnapshots, history] = await Promise.all([
    db
      .select({
        status: videoReports.status,
        videoTitleSnapshot: videoReports.videoTitleSnapshot,
        ownerUserId: reportOwnerUsers.id,
        ownerName: reportOwnerUsers.name,
        ownerHandle: reportOwnerChannels.handle,
        ownerDisplayName: reportOwnerChannels.displayName,
      })
      .from(videoReports)
      .leftJoin(reportOwnerUsers, eq(videoReports.videoOwnerUserId, reportOwnerUsers.id))
      .leftJoin(reportOwnerChannels, eq(reportOwnerUsers.id, reportOwnerChannels.userId))
      .where(eq(videoReports.videoPublicId, videoPublicId))
      .orderBy(desc(videoReports.createdAt)),
    getVideoModerationHistory(videoPublicId),
  ]);

  if (!liveVideo && reportSnapshots.length === 0 && history.length === 0) {
    throw new AdminError("NOT_FOUND", "Video moderation target not found.");
  }

  const reportCounts = {
    total: reportSnapshots.length,
    pending: 0,
    reviewing: 0,
    resolved: 0,
    dismissed: 0,
  };
  for (const r of reportSnapshots) {
    if (r.status === "pending") reportCounts.pending += 1;
    else if (r.status === "reviewing") reportCounts.reviewing += 1;
    else if (r.status === "resolved") reportCounts.resolved += 1;
    else if (r.status === "dismissed") reportCounts.dismissed += 1;
  }

  const latestSnap = reportSnapshots[0];
  const owner = liveVideo?.ownerUserId
    ? {
        userId: liveVideo.ownerUserId,
        name: liveVideo.ownerName,
        channelHandle: liveVideo.ownerHandle ?? null,
        channelDisplayName: liveVideo.ownerDisplayName ?? null,
      }
    : latestSnap?.ownerUserId
      ? {
          userId: latestSnap.ownerUserId,
          name: latestSnap.ownerName,
          channelHandle: latestSnap.ownerHandle ?? null,
          channelDisplayName: latestSnap.ownerDisplayName ?? null,
        }
      : null;

  return {
    videoPublicId,
    videoExists: Boolean(liveVideo),
    titleSnapshot: liveVideo?.title ?? latestSnap?.videoTitleSnapshot ?? videoPublicId,
    status: liveVideo?.status ?? null,
    visibility: liveVideo?.visibility ?? null,
    createdAt: liveVideo?.createdAt ?? null,
    owner,
    reportCounts,
    history,
  };
}

async function resolveLinkedReport(
  db: AppDrizzleDb,
  linkedReportPublicId: string | null | undefined,
  expectedVideoPublicId: string
): Promise<{ reportId: number; reportPublicId: string } | null> {
  const trimmed = (linkedReportPublicId ?? "").trim();
  if (!trimmed) return null;

  const rep = (
    await db
      .select({
        id: videoReports.id,
        publicId: videoReports.publicId,
        videoPublicId: videoReports.videoPublicId,
      })
      .from(videoReports)
      .where(eq(videoReports.publicId, trimmed))
      .limit(1)
  )[0];

  if (!rep) {
    throw new AdminError("NOT_FOUND", "Linked report was not found.");
  }
  if (rep.videoPublicId !== expectedVideoPublicId) {
    throw new AdminError("BAD_REQUEST", "Linked report does not belong to this video.");
  }
  return { reportId: rep.id, reportPublicId: rep.publicId };
}

export async function blockVideo(
  videoPublicId: string,
  moderatorId: number,
  input: { reason: string; linkedReportPublicId?: string | null }
): Promise<{
  videoPublicId: string;
  status: VideoStatus;
  visibility: VideoVisibility;
  updatedAt: Date;
}> {
  const reason = normalizeModerationReason(input.reason);
  const { drizzle: db, raw } = await resolveDbHandle();

  const existing = (
    await db.select().from(videos).where(eq(videos.publicId, videoPublicId)).limit(1)
  )[0];

  if (!existing) {
    throw new AdminError("NOT_FOUND", "Video not found.");
  }

  if (existing.status !== "ready") {
    throw new AdminError(
      "CONFLICT",
      existing.status === "blocked"
        ? "Video is already blocked."
        : "Only videos with status 'ready' can be blocked."
    );
  }

  const linked = await resolveLinkedReport(db, input.linkedReportPublicId, existing.publicId);
  const prevUpdatedAtMs = existing.updatedAt.getTime();
  const nextUpdatedAtMs = Math.max(Date.now(), prevUpdatedAtMs + 1);
  const now = new Date(nextUpdatedAtMs);

  const [updateRes] = await raw.batch([
    {
      sql: `UPDATE videos SET status = 'blocked', updatedAt = ? WHERE id = ? AND status = 'ready' AND updatedAt = ?`,
      params: [nextUpdatedAtMs, existing.id, prevUpdatedAtMs],
    },
    {
      sql: `INSERT INTO moderation_audit_logs (targetType, reportId, reportPublicId, videoId, videoPublicId, actorUserId, action, fromStatus, toStatus, note, createdAt)
            SELECT 'video', ?, ?, ?, ?, ?, 'video_blocked', 'ready', 'blocked', ?, ?
            WHERE EXISTS (SELECT 1 FROM videos WHERE id = ? AND status = 'blocked' AND updatedAt = ?)
              AND changes() = 1`,
      params: [
        linked?.reportId ?? null,
        linked?.reportPublicId ?? null,
        existing.id,
        existing.publicId,
        moderatorId,
        reason,
        nextUpdatedAtMs,
        existing.id,
        nextUpdatedAtMs,
      ],
    },
  ]);

  if ((updateRes?.changes ?? 0) !== 1) {
    throw new AdminError("CONFLICT", "Video status changed concurrently. Refresh and try again.");
  }

  return {
    videoPublicId: existing.publicId,
    status: "blocked",
    visibility: existing.visibility,
    updatedAt: now,
  };
}

export async function restoreVideo(
  videoPublicId: string,
  moderatorId: number,
  input: { reason: string; linkedReportPublicId?: string | null }
): Promise<{
  videoPublicId: string;
  status: VideoStatus;
  visibility: VideoVisibility;
  updatedAt: Date;
}> {
  const reason = normalizeModerationReason(input.reason);
  const { drizzle: db, raw } = await resolveDbHandle();

  const existing = (
    await db.select().from(videos).where(eq(videos.publicId, videoPublicId)).limit(1)
  )[0];

  if (!existing) {
    throw new AdminError("NOT_FOUND", "Video not found.");
  }

  if (existing.status !== "blocked") {
    throw new AdminError(
      "CONFLICT",
      existing.status === "processing"
        ? "Processing videos cannot be restored."
        : "Only blocked videos can be restored."
    );
  }

  const linked = await resolveLinkedReport(db, input.linkedReportPublicId, existing.publicId);
  const prevUpdatedAtMs = existing.updatedAt.getTime();
  const nextUpdatedAtMs = Math.max(Date.now(), prevUpdatedAtMs + 1);
  const now = new Date(nextUpdatedAtMs);

  const [updateRes] = await raw.batch([
    {
      sql: `UPDATE videos SET status = 'ready', updatedAt = ? WHERE id = ? AND status = 'blocked' AND updatedAt = ?`,
      params: [nextUpdatedAtMs, existing.id, prevUpdatedAtMs],
    },
    {
      sql: `INSERT INTO moderation_audit_logs (targetType, reportId, reportPublicId, videoId, videoPublicId, actorUserId, action, fromStatus, toStatus, note, createdAt)
            SELECT 'video', ?, ?, ?, ?, ?, 'video_restored', 'blocked', 'ready', ?, ?
            WHERE EXISTS (SELECT 1 FROM videos WHERE id = ? AND status = 'ready' AND updatedAt = ?)
              AND changes() = 1`,
      params: [
        linked?.reportId ?? null,
        linked?.reportPublicId ?? null,
        existing.id,
        existing.publicId,
        moderatorId,
        reason,
        nextUpdatedAtMs,
        existing.id,
        nextUpdatedAtMs,
      ],
    },
  ]);

  if ((updateRes?.changes ?? 0) !== 1) {
    throw new AdminError("CONFLICT", "Video status changed concurrently. Refresh and try again.");
  }

  return {
    videoPublicId: existing.publicId,
    status: "ready",
    visibility: existing.visibility,
    updatedAt: now,
  };
}

export async function setVideoVisibility(
  videoPublicId: string,
  moderatorId: number,
  input: {
    visibility: VideoVisibility;
    reason: string;
    linkedReportPublicId?: string | null;
  }
): Promise<{
  videoPublicId: string;
  status: VideoStatus;
  visibility: VideoVisibility;
  updatedAt: Date;
}> {
  const reason = normalizeModerationReason(input.reason);
  const { drizzle: db, raw } = await resolveDbHandle();

  const existing = (
    await db.select().from(videos).where(eq(videos.publicId, videoPublicId)).limit(1)
  )[0];

  if (!existing) {
    throw new AdminError("NOT_FOUND", "Video not found.");
  }

  if (existing.visibility === input.visibility) {
    throw new AdminError(
      "CONFLICT",
      `Video visibility is already set to '${input.visibility}'.`
    );
  }

  const linked = await resolveLinkedReport(db, input.linkedReportPublicId, existing.publicId);
  const prevUpdatedAtMs = existing.updatedAt.getTime();
  const nextUpdatedAtMs = Math.max(Date.now(), prevUpdatedAtMs + 1);
  const now = new Date(nextUpdatedAtMs);

  const [updateRes] = await raw.batch([
    {
      sql: `UPDATE videos SET visibility = ?, updatedAt = ? WHERE id = ? AND visibility = ? AND updatedAt = ?`,
      params: [input.visibility, nextUpdatedAtMs, existing.id, existing.visibility, prevUpdatedAtMs],
    },
    {
      sql: `INSERT INTO moderation_audit_logs (targetType, reportId, reportPublicId, videoId, videoPublicId, actorUserId, action, fromStatus, toStatus, note, createdAt)
            SELECT 'video', ?, ?, ?, ?, ?, 'video_visibility_changed', ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM videos WHERE id = ? AND visibility = ? AND updatedAt = ?)
              AND changes() = 1`,
      params: [
        linked?.reportId ?? null,
        linked?.reportPublicId ?? null,
        existing.id,
        existing.publicId,
        moderatorId,
        existing.visibility,
        input.visibility,
        reason,
        nextUpdatedAtMs,
        existing.id,
        input.visibility,
        nextUpdatedAtMs,
      ],
    },
  ]);

  if ((updateRes?.changes ?? 0) !== 1) {
    throw new AdminError(
      "CONFLICT",
      "Video visibility changed concurrently. Refresh and try again."
    );
  }

  return {
    videoPublicId: existing.publicId,
    status: existing.status,
    visibility: input.visibility,
    updatedAt: now,
  };
}
