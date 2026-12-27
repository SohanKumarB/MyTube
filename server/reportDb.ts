import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { nanoid } from "nanoid";
import {
  channels,
  moderationAuditLogs,
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  users,
  videoReports,
  videos,
  type ModerationAuditAction,
  type ReportCategory,
  type ReportStatus,
  type User,
} from "../drizzle/schema";
import { resolveDbHandle, isSqliteUniqueError } from "./dbAdapter";
import { assertAccessibleVideo, SocialError } from "./socialDb";

export { REPORT_CATEGORIES, REPORT_STATUSES };
export type { ModerationAuditAction, ReportCategory, ReportStatus };

export const MAX_REPORT_DESCRIPTION_LENGTH = 1000;
export const MIN_OTHER_DESCRIPTION_LENGTH = 10;
export const MIN_RESOLUTION_NOTE_LENGTH = 3;
export const MAX_RESOLUTION_NOTE_LENGTH = 1000;

export class ReportError extends Error {
  readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT";
  constructor(
    code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT",
    message: string
  ) {
    super(message);
    this.code = code;
  }
}

function isSqliteUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as {
    code?: string;
    message?: string;
    cause?: { code?: string; message?: string };
  };
  const code = err.code ?? err.cause?.code ?? "";
  const msg = err.message ?? err.cause?.message ?? "";
  return code === "SQLITE_CONSTRAINT_UNIQUE" || msg.includes("UNIQUE constraint failed");
}

export function normalizeReportDescription(
  raw: string | null | undefined,
  category: ReportCategory
): string | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) {
    if (category === "other") {
      throw new ReportError(
        "BAD_REQUEST",
        `Please provide at least ${MIN_OTHER_DESCRIPTION_LENGTH} characters when reporting under 'Other'.`
      );
    }
    return null;
  }

  if (trimmed.length > MAX_REPORT_DESCRIPTION_LENGTH) {
    throw new ReportError(
      "BAD_REQUEST",
      `Report description cannot exceed ${MAX_REPORT_DESCRIPTION_LENGTH} characters.`
    );
  }

  if (category === "other" && trimmed.length < MIN_OTHER_DESCRIPTION_LENGTH) {
    throw new ReportError(
      "BAD_REQUEST",
      `Please provide at least ${MIN_OTHER_DESCRIPTION_LENGTH} characters when reporting under 'Other'.`
    );
  }

  return trimmed;
}

export function normalizeResolutionNote(
  raw: string | null | undefined,
  required: boolean
): string | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) {
    if (required) {
      throw new ReportError(
        "BAD_REQUEST",
        `A resolution note (${MIN_RESOLUTION_NOTE_LENGTH}–${MAX_RESOLUTION_NOTE_LENGTH} characters) is required when resolving or dismissing a report.`
      );
    }
    return null;
  }

  if (trimmed.length < MIN_RESOLUTION_NOTE_LENGTH) {
    throw new ReportError(
      "BAD_REQUEST",
      `Resolution note must be at least ${MIN_RESOLUTION_NOTE_LENGTH} characters.`
    );
  }

  if (trimmed.length > MAX_RESOLUTION_NOTE_LENGTH) {
    throw new ReportError(
      "BAD_REQUEST",
      `Resolution note cannot exceed ${MAX_RESOLUTION_NOTE_LENGTH} characters.`
    );
  }

  return trimmed;
}

export interface SubmittedReportSummary {
  publicId: string;
  videoPublicId: string;
  category: ReportCategory;
  status: ReportStatus;
  createdAt: Date;
}

export interface MyVideoReportStatus {
  hasActiveReport: boolean;
  activeReport: {
    publicId: string;
    category: ReportCategory;
    status: ReportStatus;
    createdAt: Date;
  } | null;
}

export interface MyReportListItem {
  publicId: string;
  videoPublicId: string;
  videoTitleSnapshot: string;
  category: ReportCategory;
  description: string | null;
  status: ReportStatus;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface AdminReportListItem {
  publicId: string;
  videoPublicId: string;
  videoTitleSnapshot: string;
  videoAvailable: boolean;
  videoStatus: "processing" | "ready" | "blocked" | null;
  videoVisibility: "public" | "unlisted" | "private" | null;
  category: ReportCategory;
  description: string | null;
  status: ReportStatus;
  resolutionNote: string | null;
  reporter: {
    userId: number;
    name: string | null;
    channelHandle: string | null;
  } | null;
  assignedModerator: {
    userId: number;
    name: string | null;
  } | null;
  reviewedBy: {
    userId: number;
    name: string | null;
  } | null;
  reviewedAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ModerationAuditEntry {
  id: number;
  action: ModerationAuditAction;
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

export interface AdminReportDetail extends AdminReportListItem {
  video: {
    publicId: string;
    title: string;
    visibility: "public" | "unlisted" | "private";
    status: "processing" | "ready" | "blocked";
    durationSeconds: number;
    viewsCount: number;
    createdAt: Date;
  } | null;
  auditLogs: ModerationAuditEntry[];
}

export async function submitVideoReport(
  videoPublicId: string,
  reporter: User,
  input: { category: ReportCategory; description?: string | null }
): Promise<SubmittedReportSummary> {
  let accessibleVideo;
  try {
    const result = await assertAccessibleVideo(videoPublicId, reporter);
    accessibleVideo = result.video;
  } catch (err) {
    if (err instanceof SocialError) {
      throw new ReportError(err.code, err.message);
    }
    throw err;
  }

  if (accessibleVideo.userId === reporter.id) {
    throw new ReportError("BAD_REQUEST", "You cannot report your own video.");
  }

  const description = normalizeReportDescription(input.description, input.category);
  const { drizzle: db, raw } = await resolveDbHandle();
  const now = new Date();
  const nowMs = now.getTime();
  const publicId = nanoid(12);

  try {
    const [existingActive] = await db
      .select({ id: videoReports.id })
      .from(videoReports)
      .where(
        and(
          eq(videoReports.videoId, accessibleVideo.id),
          eq(videoReports.reporterUserId, reporter.id),
          inArray(videoReports.status, ["pending", "reviewing"])
        )
      )
      .limit(1);

    if (existingActive) {
      throw new ReportError("CONFLICT", "You already have an active report for this video.");
    }

    const batchResults = await raw.batch([
      {
        sql: `INSERT INTO video_reports (
          publicId, videoId, videoPublicId, videoTitleSnapshot, videoOwnerUserId,
          reporterUserId, category, description, status, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          publicId,
          accessibleVideo.id,
          accessibleVideo.publicId,
          accessibleVideo.title,
          accessibleVideo.userId,
          reporter.id,
          input.category,
          description,
          "pending",
          nowMs,
          nowMs,
        ],
      },
      {
        sql: `INSERT INTO moderation_audit_logs (
          targetType, reportId, reportPublicId, videoId, videoPublicId,
          actorUserId, action, fromStatus, toStatus, note, createdAt
        )
        SELECT
          'report', id, publicId, videoId, videoPublicId,
          ?, 'report_created', NULL, 'pending', NULL, ?
        FROM video_reports
        WHERE publicId = ?`,
        params: [reporter.id, nowMs, publicId],
      },
    ]);

    if (batchResults[0]?.changes !== 1) {
      throw new Error("Failed to create video report.");
    }

    return {
      publicId,
      videoPublicId: accessibleVideo.publicId,
      category: input.category,
      status: "pending",
      createdAt: now,
    };
  } catch (error) {
    if (error instanceof ReportError) throw error;
    if (isSqliteUniqueError(error)) {
      throw new ReportError("CONFLICT", "You already have an active report for this video.");
    }
    throw error;
  }
}

export async function getMyVideoReportStatus(
  videoPublicId: string,
  reporterUserId: number
): Promise<MyVideoReportStatus> {
  const { drizzle: db } = await resolveDbHandle();
  const rows = await db
    .select({
      publicId: videoReports.publicId,
      category: videoReports.category,
      status: videoReports.status,
      createdAt: videoReports.createdAt,
    })
    .from(videoReports)
    .where(
      and(
        eq(videoReports.videoPublicId, videoPublicId),
        eq(videoReports.reporterUserId, reporterUserId),
        inArray(videoReports.status, ["pending", "reviewing"])
      )
    )
    .orderBy(desc(videoReports.createdAt))
    .limit(1);

  const active = rows[0] ?? null;
  return {
    hasActiveReport: Boolean(active),
    activeReport: active,
  };
}

export async function listMyReports(
  reporterUserId: number,
  options: { limit?: number; offset?: number } = {}
): Promise<{ items: MyReportListItem[]; hasMore: boolean; nextOffset: number | null }> {
  const limit = Math.min(Math.max(1, options.limit ?? 20), 50);
  const offset = Math.max(0, options.offset ?? 0);
  const { drizzle: db } = await resolveDbHandle();

  const rows = await db
    .select({
      publicId: videoReports.publicId,
      videoPublicId: videoReports.videoPublicId,
      videoTitleSnapshot: videoReports.videoTitleSnapshot,
      category: videoReports.category,
      description: videoReports.description,
      status: videoReports.status,
      createdAt: videoReports.createdAt,
      resolvedAt: videoReports.resolvedAt,
    })
    .from(videoReports)
    .where(eq(videoReports.reporterUserId, reporterUserId))
    .orderBy(desc(videoReports.createdAt), desc(videoReports.id))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  return {
    items,
    hasMore,
    nextOffset: hasMore ? offset + items.length : null,
  };
}

export async function listAdminReports(
  options: {
    status?: ReportStatus;
    category?: ReportCategory;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{ items: AdminReportListItem[]; hasMore: boolean; nextOffset: number | null }> {
  const limit = Math.min(Math.max(1, options.limit ?? 20), 50);
  const offset = Math.max(0, options.offset ?? 0);
  const { drizzle: db } = await resolveDbHandle();

  const conditions = [];
  if (options.status) {
    conditions.push(eq(videoReports.status, options.status));
  }
  if (options.category) {
    conditions.push(eq(videoReports.category, options.category));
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

export async function getAdminReportById(reportPublicId: string): Promise<AdminReportDetail> {
  const { drizzle: db } = await resolveDbHandle();

  const reporterUsers = alias(users, "reporter_users");
  const reporterChannels = alias(channels, "reporter_channels");
  const assigneeUsers = alias(users, "assignee_users");
  const reviewerUsers = alias(users, "reviewer_users");

  const [row] = await db
    .select({
      id: videoReports.id,
      publicId: videoReports.publicId,
      videoId: videoReports.videoId,
      videoPublicId: videoReports.videoPublicId,
      videoTitleSnapshot: videoReports.videoTitleSnapshot,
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
      liveVideoPublicId: videos.publicId,
      liveVideoTitle: videos.title,
      liveVideoVisibility: videos.visibility,
      liveVideoStatus: videos.status,
      liveVideoDurationSeconds: videos.durationSeconds,
      liveVideoViewsCount: videos.viewsCount,
      liveVideoCreatedAt: videos.createdAt,
    })
    .from(videoReports)
    .leftJoin(videos, eq(videoReports.videoId, videos.id))
    .leftJoin(reporterUsers, eq(videoReports.reporterUserId, reporterUsers.id))
    .leftJoin(reporterChannels, eq(reporterUsers.id, reporterChannels.userId))
    .leftJoin(assigneeUsers, eq(videoReports.assignedModeratorId, assigneeUsers.id))
    .leftJoin(reviewerUsers, eq(videoReports.reviewedByUserId, reviewerUsers.id))
    .where(eq(videoReports.publicId, reportPublicId))
    .limit(1);

  if (!row) {
    throw new ReportError("NOT_FOUND", "Report not found.");
  }

  const auditRows = await db
    .select({
      id: moderationAuditLogs.id,
      action: moderationAuditLogs.action,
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
    .where(eq(moderationAuditLogs.reportId, row.id))
    .orderBy(asc(moderationAuditLogs.createdAt), asc(moderationAuditLogs.id));

  return {
    publicId: row.publicId,
    videoPublicId: row.videoPublicId,
    videoTitleSnapshot: row.videoTitleSnapshot,
    videoAvailable: row.videoId !== null,
    videoStatus: row.liveVideoStatus ?? null,
    videoVisibility: row.liveVideoVisibility ?? null,
    category: row.category,
    description: row.description,
    status: row.status,
    resolutionNote: row.resolutionNote,
    reporter: row.reporterUserId
      ? {
          userId: row.reporterUserId,
          name: row.reporterName,
          channelHandle: row.reporterHandle ?? null,
        }
      : null,
    assignedModerator: row.assignedModeratorId
      ? { userId: row.assignedModeratorId, name: row.assignedModeratorName }
      : null,
    reviewedBy: row.reviewedByUserId
      ? { userId: row.reviewedByUserId, name: row.reviewedByName }
      : null,
    reviewedAt: row.reviewedAt ?? null,
    resolvedAt: row.resolvedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    video:
      row.videoId !== null && row.liveVideoPublicId
        ? {
            publicId: row.liveVideoPublicId,
            title: row.liveVideoTitle ?? row.videoTitleSnapshot,
            visibility: row.liveVideoVisibility ?? "public",
            status: row.liveVideoStatus ?? "ready",
            durationSeconds: row.liveVideoDurationSeconds ?? 0,
            viewsCount: row.liveVideoViewsCount ?? 0,
            createdAt: row.liveVideoCreatedAt ?? row.createdAt,
          }
        : null,
    auditLogs: auditRows.map((a) => ({
      id: a.id,
      action: a.action,
      fromStatus: a.fromStatus ?? null,
      toStatus: a.toStatus,
      note: a.note ?? null,
      createdAt: a.createdAt,
      actor: a.actorUserId
        ? {
            userId: a.actorUserId,
            name: a.actorName,
            role: a.actorRole ?? "user",
          }
        : null,
    })),
  };
}

export async function claimAdminReport(
  reportPublicId: string,
  moderatorId: number
): Promise<{
  publicId: string;
  status: ReportStatus;
  assignedModeratorId: number | null;
  reviewedAt: Date | null;
}> {
  const { drizzle: db, raw } = await resolveDbHandle();
  const now = new Date();
  const nowMs = now.getTime();

  const [existing] = await db
    .select()
    .from(videoReports)
    .where(eq(videoReports.publicId, reportPublicId))
    .limit(1);

  if (!existing) {
    throw new ReportError("NOT_FOUND", "Report not found.");
  }

  if (existing.status !== "pending" || existing.assignedModeratorId !== null) {
    throw new ReportError(
      "CONFLICT",
      "This report has already been claimed or updated by another moderator."
    );
  }

  const reviewedAt = existing.reviewedAt ?? now;
  const reviewedAtMs = reviewedAt.getTime();

  const batchResults = await raw.batch([
    {
      sql: `UPDATE video_reports
            SET status = 'reviewing',
                assignedModeratorId = ?,
                reviewedAt = COALESCE(reviewedAt, ?),
                updatedAt = ?
            WHERE id = ?
              AND status = 'pending'
              AND assignedModeratorId IS NULL`,
      params: [moderatorId, reviewedAtMs, nowMs, existing.id],
    },
    {
      sql: `INSERT INTO moderation_audit_logs (
              targetType, reportId, reportPublicId, videoId, videoPublicId,
              actorUserId, action, fromStatus, toStatus, note, createdAt
            )
            SELECT
              'report', id, publicId, videoId, videoPublicId,
              ?, 'report_assigned', 'pending', 'reviewing', NULL, ?
            FROM video_reports
            WHERE id = ?
              AND status = 'reviewing'
              AND assignedModeratorId = ?
              AND updatedAt = ?
              AND changes() = 1`,
      params: [moderatorId, nowMs, existing.id, moderatorId, nowMs],
    },
  ]);

  if (batchResults[0]?.changes !== 1) {
    throw new ReportError(
      "CONFLICT",
      "This report has already been claimed or updated by another moderator."
    );
  }

  return {
    publicId: existing.publicId,
    status: "reviewing",
    assignedModeratorId: moderatorId,
    reviewedAt,
  };
}

export async function updateAdminReportStatus(
  reportPublicId: string,
  moderatorId: number,
  input: {
    status: "reviewing" | "resolved" | "dismissed";
    resolutionNote?: string | null;
  }
): Promise<{
  publicId: string;
  status: ReportStatus;
  assignedModeratorId: number | null;
  reviewedByUserId: number | null;
  resolutionNote: string | null;
  reviewedAt: Date | null;
  resolvedAt: Date | null;
}> {
  const isTerminal = input.status === "resolved" || input.status === "dismissed";
  const normalizedNote = normalizeResolutionNote(input.resolutionNote, isTerminal);

  const { drizzle: db, raw } = await resolveDbHandle();
  const now = new Date();
  const nowMs = now.getTime();

  const [existing] = await db
    .select()
    .from(videoReports)
    .where(eq(videoReports.publicId, reportPublicId))
    .limit(1);

  if (!existing) {
    throw new ReportError("NOT_FOUND", "Report not found.");
  }

  if (existing.status === "resolved" || existing.status === "dismissed") {
    throw new ReportError(
      "CONFLICT",
      "Finalized reports cannot be reopened or changed to another status."
    );
  }

  if (input.status === "reviewing") {
    if (existing.status !== "pending" || existing.assignedModeratorId !== null) {
      throw new ReportError(
        "CONFLICT",
        "Only unclaimed pending reports can transition to reviewing."
      );
    }

    const reviewedAt = existing.reviewedAt ?? now;
    const reviewedAtMs = reviewedAt.getTime();

    const batchResults = await raw.batch([
      {
        sql: `UPDATE video_reports
              SET status = 'reviewing',
                  assignedModeratorId = ?,
                  reviewedAt = COALESCE(reviewedAt, ?),
                  updatedAt = ?
              WHERE id = ?
                AND status = 'pending'
                AND assignedModeratorId IS NULL`,
        params: [moderatorId, reviewedAtMs, nowMs, existing.id],
      },
      {
        sql: `INSERT INTO moderation_audit_logs (
                targetType, reportId, reportPublicId, videoId, videoPublicId,
                actorUserId, action, fromStatus, toStatus, note, createdAt
              )
              SELECT
                'report', id, publicId, videoId, videoPublicId,
                ?, 'report_status_changed', 'pending', 'reviewing', ?, ?
              FROM video_reports
              WHERE id = ?
                AND status = 'reviewing'
                AND assignedModeratorId = ?
                AND updatedAt = ?
                AND changes() = 1`,
        params: [moderatorId, normalizedNote, nowMs, existing.id, moderatorId, nowMs],
      },
    ]);

    if (batchResults[0]?.changes !== 1) {
      throw new ReportError(
        "CONFLICT",
        "Report status changed concurrently. Refresh and try again."
      );
    }

    return {
      publicId: existing.publicId,
      status: "reviewing",
      assignedModeratorId: moderatorId,
      reviewedByUserId: existing.reviewedByUserId ?? null,
      resolutionNote: existing.resolutionNote ?? null,
      reviewedAt,
      resolvedAt: existing.resolvedAt ?? null,
    };
  }

  // Terminal transitions: only allowed from "reviewing"
  if (existing.status !== "reviewing") {
    throw new ReportError(
      "CONFLICT",
      "A report must be claimed or placed in reviewing before it can be resolved or dismissed."
    );
  }

  if (existing.assignedModeratorId !== null && existing.assignedModeratorId !== moderatorId) {
    throw new ReportError(
      "CONFLICT",
      "This report is currently assigned to another moderator."
    );
  }

  const reviewedAt = existing.reviewedAt ?? now;
  const reviewedAtMs = reviewedAt.getTime();
  const auditAction: ModerationAuditAction =
    input.status === "resolved" ? "report_resolved" : "report_dismissed";

  const batchResults = await raw.batch([
    {
      sql: `UPDATE video_reports
            SET status = ?,
                reviewedByUserId = ?,
                resolutionNote = ?,
                reviewedAt = COALESCE(reviewedAt, ?),
                resolvedAt = ?,
                updatedAt = ?
            WHERE id = ?
              AND status = 'reviewing'
              AND (assignedModeratorId IS NULL OR assignedModeratorId = ?)`,
      params: [
        input.status,
        moderatorId,
        normalizedNote,
        reviewedAtMs,
        nowMs,
        nowMs,
        existing.id,
        moderatorId,
      ],
    },
    {
      sql: `INSERT INTO moderation_audit_logs (
              targetType, reportId, reportPublicId, videoId, videoPublicId,
              actorUserId, action, fromStatus, toStatus, note, createdAt
            )
            SELECT
              'report', id, publicId, videoId, videoPublicId,
              ?, ?, 'reviewing', ?, ?, ?
            FROM video_reports
            WHERE id = ?
              AND status = ?
              AND updatedAt = ?
              AND changes() = 1`,
      params: [
        moderatorId,
        auditAction,
        input.status,
        normalizedNote,
        nowMs,
        existing.id,
        input.status,
        nowMs,
      ],
    },
  ]);

  if (batchResults[0]?.changes !== 1) {
    throw new ReportError(
      "CONFLICT",
      "Report status was already updated by another moderator."
    );
  }

  return {
    publicId: existing.publicId,
    status: input.status,
    assignedModeratorId: existing.assignedModeratorId,
    reviewedByUserId: moderatorId,
    resolutionNote: normalizedNote,
    reviewedAt,
    resolvedAt: now,
  };
}
