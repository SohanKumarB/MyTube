import { relations, sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * Core user table backing auth flow.
 * Preserves original user columns while using SQLite storage.
 */
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  openId: text("openId").notNull().unique(),
  name: text("name"),
  email: text("email"),
  loginMethod: text("loginMethod"),
  role: text("role", { enum: ["user", "admin"] }).default("user").notNull(),
  createdAt: integer("createdAt", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date()),
  lastSignedIn: integer("lastSignedIn", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * Local email/password credentials stored separately from `users`
 * so password hashes are never selected or serialized with user profiles.
 */
export const userCredentials = sqliteTable(
  "user_credentials",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("userId")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull().unique(),
    passwordHash: text("passwordHash").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [uniqueIndex("user_credentials_email_idx").on(table.email)]
);

/**
 * Persistent server-side sessions backed by SQLite (token stored as SHA-256 hash).
 */
export const sessions = sqliteTable(
  "sessions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tokenHash: text("tokenHash").notNull().unique(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("sessions_user_idx").on(table.userId),
    index("sessions_expires_idx").on(table.expiresAt),
  ]
);

/**
 * Creator channel & public profile metadata (1:1 with users).
 */
export const channels = sqliteTable(
  "channels",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("userId")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    handle: text("handle").notNull().unique(),
    displayName: text("displayName").notNull(),
    bio: text("bio"),
    avatarUrl: text("avatarUrl"),
    bannerUrl: text("bannerUrl"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [uniqueIndex("channels_handle_idx").on(table.handle)]
);

export type Channel = typeof channels.$inferSelect;
export type InsertChannel = typeof channels.$inferInsert;

/**
 * Video categories used for discovery, filtering, and recommendations.
 */
export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export type Category = typeof categories.$inferSelect;
export type InsertCategory = typeof categories.$inferInsert;

/**
 * Core videos table (uploaded videos & metadata).
 */
export const videos = sqliteTable(
  "videos",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    publicId: text("publicId").notNull().unique(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: integer("categoryId").references(() => categories.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    videoUrl: text("videoUrl").notNull(),
    videoStorageKey: text("videoStorageKey"),
    thumbnailUrl: text("thumbnailUrl"),
    thumbnailStorageKey: text("thumbnailStorageKey"),
    mimeType: text("mimeType"),
    fileSizeBytes: integer("fileSizeBytes"),
    durationSeconds: integer("durationSeconds").default(0).notNull(),
    visibility: text("visibility", { enum: ["public", "unlisted", "private"] })
      .default("public")
      .notNull(),
    status: text("status", { enum: ["processing", "ready", "blocked"] })
      .default("ready")
      .notNull(),
    viewsCount: integer("viewsCount").default(0).notNull(),
    tagsJson: text("tagsJson"),
    aiSummary: text("aiSummary"),
    aiCaptionsVtt: text("aiCaptionsVtt"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [
    index("videos_user_idx").on(table.userId),
    index("videos_category_idx").on(table.categoryId),
    index("videos_visibility_created_idx").on(table.visibility, table.createdAt),
  ]
);

export type Video = typeof videos.$inferSelect;
export type InsertVideo = typeof videos.$inferInsert;

/**
 * Tracks uploaded local media files and binds them to the uploading user
 * until claimed by a video or channel record (enables ownership checks & orphan cleanup).
 */
export const mediaUploads = sqliteTable(
  "media_uploads",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    storageKey: text("storageKey").notNull().unique(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["video", "image"] }).notNull(),
    bucket: text("bucket", { enum: ["videos", "thumbnails", "avatars", "banners"] }).notNull(),
    mimeType: text("mimeType").notNull(),
    fileSizeBytes: integer("fileSizeBytes").notNull(),
    claimedAt: integer("claimedAt", { mode: "timestamp_ms" }),
    claimedByEntity: text("claimedByEntity"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("media_uploads_user_idx").on(table.userId),
    index("media_uploads_claimed_idx").on(table.claimedAt, table.createdAt),
  ]
);

export type MediaUpload = typeof mediaUploads.$inferSelect;

/**
 * User playlists (standard playlists + Watch Later).
 */
export const playlists = sqliteTable(
  "playlists",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    publicId: text("publicId").notNull().unique(),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    visibility: text("visibility", { enum: ["public", "unlisted", "private"] })
      .default("private")
      .notNull(),
    isSystemWatchLater: integer("isSystemWatchLater", { mode: "boolean" }).default(false).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [
    index("playlists_user_idx").on(table.userId),
    uniqueIndex("playlists_watch_later_unique_idx")
      .on(table.userId)
      .where(sql`${table.isSystemWatchLater} = 1`),
  ]
);

export const playlistItems = sqliteTable(
  "playlist_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    playlistId: integer("playlistId")
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    position: integer("position").default(0).notNull(),
    addedAt: integer("addedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("playlist_items_unique_idx").on(table.playlistId, table.videoId),
    index("playlist_items_order_idx").on(table.playlistId, table.position),
  ]
);

export const comments = sqliteTable(
  "comments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    parentId: integer("parentId"),
    body: text("body").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [
    index("comments_video_idx").on(table.videoId, table.createdAt),
    index("comments_parent_idx").on(table.parentId, table.createdAt),
  ]
);

export const videoLikes = sqliteTable(
  "video_likes",
  {
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    value: integer("value").notNull(), // 1 = like, -1 = dislike
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.videoId] }),
    index("video_likes_video_created_idx").on(table.videoId, table.createdAt),
  ]
);

export const subscriptions = sqliteTable(
  "subscriptions",
  {
    subscriberId: integer("subscriberId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channelUserId: integer("channelUserId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.subscriberId, table.channelUserId] }),
    index("subscriptions_channel_idx").on(table.channelUserId, table.createdAt),
  ]
);

export const watchHistory = sqliteTable(
  "watch_history",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    progressSeconds: integer("progressSeconds").default(0).notNull(),
    watchedAt: integer("watchedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("watch_history_user_video_idx").on(table.userId, table.videoId),
    index("watch_history_recent_idx").on(table.userId, table.watchedAt),
  ]
);

/**
 * Daily UTC rollups per video for views and tracked watch-time telemetry.
 * Populated forward from Stage C1 onward (never backfilled synthetically).
 */
export const videoDailyMetrics = sqliteTable(
  "video_daily_metrics",
  {
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    dayKey: text("dayKey").notNull(), // UTC YYYY-MM-DD
    viewsCount: integer("viewsCount").default(0).notNull(),
    watchSeconds: integer("watchSeconds").default(0).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.videoId, table.dayKey] }),
    index("video_daily_metrics_day_idx").on(table.dayKey),
  ]
);

export type VideoDailyMetric = typeof videoDailyMetrics.$inferSelect;

export const REPORT_CATEGORIES = [
  "spam_misleading",
  "harassment_bullying",
  "harmful_dangerous",
  "copyright",
  "inappropriate",
  "other",
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const REPORT_STATUSES = [
  "pending",
  "reviewing",
  "resolved",
  "dismissed",
] as const;

export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const MODERATION_AUDIT_TARGET_TYPES = ["report", "video"] as const;

export type ModerationAuditTargetType = (typeof MODERATION_AUDIT_TARGET_TYPES)[number];

export const MODERATION_AUDIT_ACTIONS = [
  "report_created",
  "report_assigned",
  "report_status_changed",
  "report_resolved",
  "report_dismissed",
  "video_blocked",
  "video_restored",
  "video_visibility_changed",
] as const;

export type ModerationAuditAction = (typeof MODERATION_AUDIT_ACTIONS)[number];

/**
 * User-submitted content reports against videos, retaining immutable video snapshots
 * and nullable foreign keys so moderation trails survive video or account deletion.
 */
export const videoReports = sqliteTable(
  "video_reports",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    publicId: text("publicId").notNull(),
    videoId: integer("videoId").references(() => videos.id, { onDelete: "set null" }),
    videoPublicId: text("videoPublicId").notNull(),
    videoTitleSnapshot: text("videoTitleSnapshot").notNull(),
    videoOwnerUserId: integer("videoOwnerUserId").references(() => users.id, { onDelete: "set null" }),
    reporterUserId: integer("reporterUserId").references(() => users.id, { onDelete: "set null" }),
    category: text("category", { enum: REPORT_CATEGORIES }).notNull(),
    description: text("description"),
    status: text("status", { enum: REPORT_STATUSES }).default("pending").notNull(),
    assignedModeratorId: integer("assignedModeratorId").references(() => users.id, {
      onDelete: "set null",
    }),
    reviewedByUserId: integer("reviewedByUserId").references(() => users.id, {
      onDelete: "set null",
    }),
    resolutionNote: text("resolutionNote"),
    reviewedAt: integer("reviewedAt", { mode: "timestamp_ms" }),
    resolvedAt: integer("resolvedAt", { mode: "timestamp_ms" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("video_reports_public_id_idx").on(table.publicId),
    index("video_reports_status_created_idx").on(table.status, table.createdAt),
    index("video_reports_video_created_idx").on(table.videoId, table.createdAt),
    index("video_reports_reporter_created_idx").on(table.reporterUserId, table.createdAt),
    index("video_reports_assignee_status_idx").on(table.assignedModeratorId, table.status),
    uniqueIndex("video_reports_active_user_video_idx")
      .on(table.videoId, table.reporterUserId)
      .where(
        sql`${table.videoId} IS NOT NULL AND ${table.reporterUserId} IS NOT NULL AND ${table.status} IN ('pending', 'reviewing')`
      ),
  ]
);

export type VideoReport = typeof videoReports.$inferSelect;

/**
 * Append-only moderation audit trail recording report lifecycle events and deliberate video moderation actions.
 */
export const moderationAuditLogs = sqliteTable(
  "moderation_audit_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    targetType: text("targetType", { enum: MODERATION_AUDIT_TARGET_TYPES })
      .default("report")
      .notNull(),
    reportId: integer("reportId").references(() => videoReports.id, { onDelete: "set null" }),
    reportPublicId: text("reportPublicId"),
    videoId: integer("videoId").references(() => videos.id, { onDelete: "set null" }),
    videoPublicId: text("videoPublicId"),
    actorUserId: integer("actorUserId").references(() => users.id, { onDelete: "set null" }),
    action: text("action", { enum: MODERATION_AUDIT_ACTIONS }).notNull(),
    fromStatus: text("fromStatus"),
    toStatus: text("toStatus"),
    note: text("note"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("moderation_audit_logs_report_created_idx").on(table.reportId, table.createdAt),
    index("moderation_audit_logs_actor_created_idx").on(table.actorUserId, table.createdAt),
    index("moderation_audit_logs_video_created_idx").on(table.videoId, table.createdAt),
    index("moderation_audit_logs_video_public_idx").on(table.videoPublicId, table.createdAt),
    index("moderation_audit_logs_created_idx").on(table.createdAt),
  ]
);

export type ModerationAuditLog = typeof moderationAuditLogs.$inferSelect;

export const TRANSCRIPT_SOURCE_TYPES = [
  "creator_vtt",
  "creator_srt",
  "creator_text",
  "provider_stt",
] as const;

export type TranscriptSourceType = (typeof TRANSCRIPT_SOURCE_TYPES)[number];

export const AI_DISCLOSURE_VERSION = "v1" as const;
export const AI_CONSENT_PURPOSE = "video_ai_processing" as const;

/**
 * Primary normalized video transcript & caption store (1 active transcript per video).
 * Captures explicit creator consent metadata required before external AI provider egress.
 */
export const videoTranscripts = sqliteTable(
  "video_transcripts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    videoId: integer("videoId")
      .notNull()
      .unique()
      .references(() => videos.id, { onDelete: "cascade" }),
    sourceType: text("sourceType", { enum: TRANSCRIPT_SOURCE_TYPES }).notNull(),
    language: text("language").default("en").notNull(),
    version: integer("version").default(1).notNull(),
    hasTimestamps: integer("hasTimestamps", { mode: "boolean" }).default(false).notNull(),
    cueCount: integer("cueCount").default(0).notNull(),
    wordCount: integer("wordCount").default(0).notNull(),
    contentHash: text("contentHash").notNull(),
    fullText: text("fullText").notNull(),
    vttText: text("vttText"),
    allowExternalAi: integer("allowExternalAi", { mode: "boolean" }).default(false).notNull(),
    externalAiConsentAt: integer("externalAiConsentAt", { mode: "timestamp_ms" }),
    externalAiConsentPurpose: text("externalAiConsentPurpose"),
    externalAiDisclosureVersion: text("externalAiDisclosureVersion"),
    createdByUserId: integer("createdByUserId").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [uniqueIndex("video_transcripts_video_id_idx").on(table.videoId)]
);

export type VideoTranscript = typeof videoTranscripts.$inferSelect;

/**
 * Normalized timestamped caption & transcript cues belonging to an active video_transcripts row.
 */
export const videoTranscriptSegments = sqliteTable(
  "video_transcript_segments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    transcriptId: integer("transcriptId")
      .notNull()
      .references(() => videoTranscripts.id, { onDelete: "cascade" }),
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    cueIndex: integer("cueIndex").notNull(),
    startMs: integer("startMs").notNull(),
    endMs: integer("endMs").notNull(),
    text: text("text").notNull(),
  },
  (table) => [
    uniqueIndex("transcript_segments_transcript_cue_idx").on(table.transcriptId, table.cueIndex),
    index("transcript_segments_video_start_idx").on(table.videoId, table.startMs),
  ]
);

export type VideoTranscriptSegment = typeof videoTranscriptSegments.$inferSelect;

export const AI_ARTIFACT_TYPES = ["summary", "chapters", "learning_notes"] as const;
export type AiArtifactType = (typeof AI_ARTIFACT_TYPES)[number];

export const AI_ARTIFACT_STATUSES = [
  "ready",
  "insufficient_context",
  "skipped_no_timestamps",
] as const;
export type AiArtifactStatus = (typeof AI_ARTIFACT_STATUSES)[number];

export const AI_JOB_STATUSES = [
  "queued",
  "processing",
  "completed",
  "failed",
  "cancelled",
] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

/**
 * Validated, versioned AI outputs generated from consented video transcripts.
 * Stores one current artifact per (videoId, artifactType).
 */
export const videoAiArtifacts = sqliteTable(
  "video_ai_artifacts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    publicId: text("publicId").notNull().unique(),
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    transcriptId: integer("transcriptId")
      .notNull()
      .references(() => videoTranscripts.id, { onDelete: "cascade" }),
    artifactType: text("artifactType", { enum: AI_ARTIFACT_TYPES }).notNull(),
    transcriptVersion: integer("transcriptVersion").notNull(),
    transcriptContentHash: text("transcriptContentHash").notNull(),
    status: text("status", { enum: AI_ARTIFACT_STATUSES }).notNull(),
    provider: text("provider"),
    model: text("model"),
    payloadJson: text("payloadJson").notNull(),
    generatedByUserId: integer("generatedByUserId").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("video_ai_artifacts_public_id_idx").on(table.publicId),
    uniqueIndex("video_ai_artifacts_video_type_idx").on(table.videoId, table.artifactType),
    index("video_ai_artifacts_transcript_idx").on(table.transcriptId),
  ]
);

export type VideoAiArtifact = typeof videoAiArtifacts.$inferSelect;

/**
 * Persistent SQLite job queue for background AI video intelligence generation.
 */
export const videoAiJobs = sqliteTable(
  "video_ai_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    publicId: text("publicId").notNull().unique(),
    videoId: integer("videoId")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    transcriptId: integer("transcriptId")
      .notNull()
      .references(() => videoTranscripts.id, { onDelete: "cascade" }),
    requestedByUserId: integer("requestedByUserId").references(() => users.id, {
      onDelete: "set null",
    }),
    artifactType: text("artifactType", { enum: AI_ARTIFACT_TYPES }).notNull(),
    transcriptVersion: integer("transcriptVersion").notNull(),
    transcriptContentHash: text("transcriptContentHash").notNull(),
    status: text("status", { enum: AI_JOB_STATUSES }).default("queued").notNull(),
    provider: text("provider"),
    model: text("model"),
    attempts: integer("attempts").default(0).notNull(),
    errorCode: text("errorCode"),
    errorMessage: text("errorMessage"),
    leaseOwner: text("leaseOwner"),
    lockedAt: integer("lockedAt", { mode: "timestamp_ms" }),
    startedAt: integer("startedAt", { mode: "timestamp_ms" }),
    completedAt: integer("completedAt", { mode: "timestamp_ms" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("video_ai_jobs_public_id_idx").on(table.publicId),
    uniqueIndex("video_ai_jobs_active_video_type_idx")
      .on(table.videoId, table.artifactType)
      .where(sql`${table.status} IN ('queued', 'processing')`),
    index("video_ai_jobs_status_created_idx").on(table.status, table.createdAt),
    index("video_ai_jobs_video_created_idx").on(table.videoId, table.createdAt),
    index("video_ai_jobs_requester_created_idx").on(table.requestedByUserId, table.createdAt),
  ]
);

export type VideoAiJob = typeof videoAiJobs.$inferSelect;

export const usersRelations = relations(users, ({ one, many }) => ({
  channel: one(channels, { fields: [users.id], references: [channels.userId] }),
  videos: many(videos),
  playlists: many(playlists),
}));

export const channelsRelations = relations(channels, ({ one }) => ({
  user: one(users, { fields: [channels.userId], references: [users.id] }),
}));

export const videosRelations = relations(videos, ({ one, many }) => ({
  author: one(users, { fields: [videos.userId], references: [users.id] }),
  category: one(categories, { fields: [videos.categoryId], references: [categories.id] }),
  comments: many(comments),
  transcript: one(videoTranscripts, { fields: [videos.id], references: [videoTranscripts.videoId] }),
}));
