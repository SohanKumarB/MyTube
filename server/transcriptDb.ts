import { asc, eq } from "drizzle-orm";
import {
  AI_CONSENT_PURPOSE,
  AI_DISCLOSURE_VERSION,
  videoTranscriptSegments,
  videoTranscripts,
  videos,
  type TranscriptSourceType,
  type User,
  type Video,
} from "../drizzle/schema";
import { isSqliteUniqueError, resolveDbHandle, type SqlStatement } from "./dbAdapter";
import {
  parseAndNormalizeTranscript,
  TranscriptValidationError,
  type TranscriptInputFormat,
} from "./transcriptParser";

// Single-row INSERT ... SELECT avoids SQLite/D1 SQLITE_MAX_COMPOUND_SELECT limits regardless of cue count.

interface TranscriptCommitGuard {
  transcriptId: number;
  expectedVersion: number;
  sourceType: TranscriptSourceType;
  language: string;
  contentHash: string;
  allowExternalAi: number;
  updatedAtMs: number;
}

const TRANSCRIPT_COMMIT_EXISTS_SQL = `EXISTS (
  SELECT 1
  FROM video_transcripts
  WHERE id = ?
    AND version = ?
    AND sourceType = ?
    AND language = ?
    AND contentHash = ?
    AND allowExternalAi = ?
    AND updatedAt = ?
)`;

function guardParams(guard: TranscriptCommitGuard): unknown[] {
  return [
    guard.transcriptId,
    guard.expectedVersion,
    guard.sourceType,
    guard.language,
    guard.contentHash,
    guard.allowExternalAi,
    guard.updatedAtMs,
  ];
}

function buildSyncTranscriptFtsStatements(
  videoId: number,
  fullText: string | null,
  guard?: TranscriptCommitGuard
): SqlStatement[] {
  const stmts: SqlStatement[] = [
    guard
      ? {
          sql: `DELETE FROM video_transcript_fts WHERE videoId = ? AND ${TRANSCRIPT_COMMIT_EXISTS_SQL}`,
          params: [videoId, ...guardParams(guard)],
        }
      : {
          sql: "DELETE FROM video_transcript_fts WHERE videoId = ?",
          params: [videoId],
        },
  ];
  if (fullText !== null && fullText.length > 0) {
    stmts.push(
      guard
        ? {
            sql: `INSERT INTO video_transcript_fts (videoId, fullText)
                  SELECT ?, ?
                  WHERE ${TRANSCRIPT_COMMIT_EXISTS_SQL}`,
            params: [videoId, fullText, ...guardParams(guard)],
          }
        : {
            sql: "INSERT INTO video_transcript_fts (videoId, fullText) VALUES (?, ?)",
            params: [videoId, fullText],
          }
    );
  }
  return stmts;
}

function buildClearSegmentFtsStatement(
  videoId: number,
  guard?: TranscriptCommitGuard
): SqlStatement {
  return guard
    ? {
        sql: `DELETE FROM video_transcript_segment_fts WHERE videoId = ? AND ${TRANSCRIPT_COMMIT_EXISTS_SQL}`,
        params: [videoId, ...guardParams(guard)],
      }
    : {
        sql: "DELETE FROM video_transcript_segment_fts WHERE videoId = ?",
        params: [videoId],
      };
}

function buildCancelActiveAiJobsStatement(
  videoId: number,
  errorCode: string,
  errorMessage: string,
  nowMs: number,
  guard?: TranscriptCommitGuard
): SqlStatement {
  return {
    sql: `UPDATE video_ai_jobs
          SET status = 'cancelled',
              errorCode = ?,
              errorMessage = ?,
              leaseOwner = NULL,
              lockedAt = NULL,
              completedAt = ?,
              updatedAt = ?
          WHERE videoId = ?
            AND status IN ('queued', 'processing')${guard ? ` AND ${TRANSCRIPT_COMMIT_EXISTS_SQL}` : ""}`,
    params: [
      errorCode,
      errorMessage,
      nowMs,
      nowMs,
      videoId,
      ...(guard ? guardParams(guard) : []),
    ],
  };
}

export class TranscriptDbError extends Error {
  readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT";
  constructor(code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT", message: string) {
    super(message);
    this.name = "TranscriptDbError";
    this.code = code;
  }
}

export interface TranscriptSegmentView {
  cueIndex: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface TranscriptDetailsView {
  sourceType: TranscriptSourceType;
  language: string;
  version: number;
  hasTimestamps: boolean;
  cueCount: number;
  wordCount: number;
  contentHash: string;
  fullText: string;
  captionsUrl: string | null;
  updatedAt: Date;
  allowExternalAi?: boolean;
  externalAiConsentAt?: Date | null;
  externalAiConsentPurpose?: string | null;
  externalAiDisclosureVersion?: string | null;
}

export interface ViewerTranscriptResponse {
  exists: boolean;
  disclosureVersion: typeof AI_DISCLOSURE_VERSION;
  consentPurpose: typeof AI_CONSENT_PURPOSE;
  transcript: TranscriptDetailsView | null;
  segments: TranscriptSegmentView[];
}

export function assertReadableVideo(video: Video | undefined, viewer: User | null): Video {
  if (!video) {
    throw new TranscriptDbError("NOT_FOUND", "Video not found.");
  }
  if (video.status === "blocked") {
    throw new TranscriptDbError("FORBIDDEN", "This video is unavailable due to moderation.");
  }
  const isOwnerOrAdmin = Boolean(viewer && (viewer.id === video.userId || viewer.role === "admin"));
  if (video.visibility === "private" && !isOwnerOrAdmin) {
    throw new TranscriptDbError("FORBIDDEN", "This video is private.");
  }
  if (video.status !== "ready" && !isOwnerOrAdmin) {
    throw new TranscriptDbError("FORBIDDEN", "This video is unavailable.");
  }
  return video;
}

function formatTranscriptView(
  videoPublicId: string,
  row: typeof videoTranscripts.$inferSelect,
  includeOwnerConsent: boolean
): TranscriptDetailsView {
  return {
    sourceType: row.sourceType,
    language: row.language,
    version: row.version,
    hasTimestamps: row.hasTimestamps,
    cueCount: row.cueCount,
    wordCount: row.wordCount,
    contentHash: row.contentHash,
    fullText: row.fullText,
    captionsUrl:
      row.hasTimestamps && row.vttText
        ? `/api/media/captions/${videoPublicId}?v=${row.version}`
        : null,
    updatedAt: row.updatedAt,
    ...(includeOwnerConsent
      ? {
          allowExternalAi: row.allowExternalAi,
          externalAiConsentAt: row.externalAiConsentAt ?? null,
          externalAiConsentPurpose: row.externalAiConsentPurpose ?? null,
          externalAiDisclosureVersion: row.externalAiDisclosureVersion ?? null,
        }
      : {}),
  };
}

export async function getVideoTranscriptForViewer(
  videoPublicId: string,
  viewer: User | null
): Promise<ViewerTranscriptResponse> {
  const { drizzle: db } = await resolveDbHandle();
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  const accessible = assertReadableVideo(video, viewer);

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, accessible.id))
    .limit(1);

  if (!transcript) {
    return {
      exists: false,
      disclosureVersion: AI_DISCLOSURE_VERSION,
      consentPurpose: AI_CONSENT_PURPOSE,
      transcript: null,
      segments: [],
    };
  }

  const segmentRows = transcript.hasTimestamps
    ? await db
        .select({
          cueIndex: videoTranscriptSegments.cueIndex,
          startMs: videoTranscriptSegments.startMs,
          endMs: videoTranscriptSegments.endMs,
          text: videoTranscriptSegments.text,
        })
        .from(videoTranscriptSegments)
        .where(eq(videoTranscriptSegments.transcriptId, transcript.id))
        .orderBy(asc(videoTranscriptSegments.cueIndex))
    : [];

  const isOwner = Boolean(viewer && viewer.id === accessible.userId);
  return {
    exists: true,
    disclosureVersion: AI_DISCLOSURE_VERSION,
    consentPurpose: AI_CONSENT_PURPOSE,
    transcript: formatTranscriptView(accessible.publicId, transcript, isOwner),
    segments: segmentRows,
  };
}

export async function upsertCreatorTranscript(
  actor: User,
  input: {
    publicId: string;
    format: TranscriptInputFormat;
    content: string;
    language?: string;
    allowExternalAi?: boolean;
  }
): Promise<{ unchanged: boolean; transcript: TranscriptDetailsView }> {
  const { drizzle: db, raw } = await resolveDbHandle();

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, input.publicId))
    .limit(1);

  if (!video) {
    throw new TranscriptDbError("NOT_FOUND", "Video not found.");
  }
  if (video.userId !== actor.id) {
    throw new TranscriptDbError("FORBIDDEN", "Only the video owner can manage transcripts.");
  }
  if (video.status === "blocked") {
    throw new TranscriptDbError(
      "FORBIDDEN",
      "This video is blocked by moderation and transcripts cannot be modified."
    );
  }

  let parsed;
  try {
    parsed = parseAndNormalizeTranscript({
      format: input.format,
      content: input.content,
      language: input.language,
      videoDurationSeconds: video.durationSeconds,
    });
  } catch (err) {
    if (err instanceof TranscriptValidationError) {
      throw new TranscriptDbError("BAD_REQUEST", err.message);
    }
    throw err;
  }

  const [existing] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, video.id))
    .limit(1);

  const now = new Date();
  const nowMs = now.getTime();
  const desiredConsent =
    input.allowExternalAi !== undefined
      ? input.allowExternalAi
      : existing
        ? existing.allowExternalAi
        : false;

  const existingConsentAtMs = existing?.externalAiConsentAt
    ? existing.externalAiConsentAt.getTime()
    : null;
  const effectiveConsentAtMs = desiredConsent
    ? existing?.allowExternalAi
      ? (existingConsentAtMs ?? nowMs)
      : nowMs
    : null;
  const effectiveConsentPurpose = desiredConsent ? AI_CONSENT_PURPOSE : null;
  const effectiveDisclosureVersion = desiredConsent ? AI_DISCLOSURE_VERSION : null;

  if (
    existing &&
    existing.contentHash === parsed.contentHash &&
    existing.sourceType === parsed.sourceType &&
    existing.language === parsed.language
  ) {
    if (existing.allowExternalAi === desiredConsent) {
      return {
        unchanged: true,
        transcript: formatTranscriptView(video.publicId, existing, true),
      };
    }

    const statements: SqlStatement[] = [
      {
        sql: `UPDATE video_transcripts
              SET allowExternalAi = ?,
                  externalAiConsentAt = ?,
                  externalAiConsentPurpose = ?,
                  externalAiDisclosureVersion = ?,
                  updatedAt = ?
              WHERE id = ?`,
        params: [
          desiredConsent ? 1 : 0,
          effectiveConsentAtMs,
          effectiveConsentPurpose,
          effectiveDisclosureVersion,
          nowMs,
          existing.id,
        ],
      },
    ];

    if (!desiredConsent) {
      statements.push(
        buildCancelActiveAiJobsStatement(
          video.id,
          "CONSENT_REVOKED",
          "External AI consent was revoked.",
          nowMs
        )
      );
    }

    await raw.batch(statements);

    const [updatedConsent] = await db
      .select()
      .from(videoTranscripts)
      .where(eq(videoTranscripts.id, existing.id))
      .limit(1);

    return {
      unchanged: false,
      transcript: formatTranscriptView(video.publicId, updatedConsent ?? existing, true),
    };
  }

  const statements: SqlStatement[] = [];
  let commitGuard: TranscriptCommitGuard | undefined;

  if (existing) {
    commitGuard = {
      transcriptId: existing.id,
      expectedVersion: existing.version + 1,
      sourceType: parsed.sourceType,
      language: parsed.language,
      contentHash: parsed.contentHash,
      allowExternalAi: desiredConsent ? 1 : 0,
      updatedAtMs: nowMs,
    };

    // Execute optimistic UPDATE first, then gate every segment/FTS/job mutation on this exact commit.
    statements.push({
      sql: `UPDATE video_transcripts
            SET sourceType = ?,
                language = ?,
                version = version + 1,
                hasTimestamps = ?,
                cueCount = ?,
                wordCount = ?,
                contentHash = ?,
                fullText = ?,
                vttText = ?,
                createdByUserId = ?,
                allowExternalAi = ?,
                externalAiConsentAt = ?,
                externalAiConsentPurpose = ?,
                externalAiDisclosureVersion = ?,
                updatedAt = ?
            WHERE id = ?
              AND version = ?`,
      params: [
        parsed.sourceType,
        parsed.language,
        parsed.hasTimestamps ? 1 : 0,
        parsed.cueCount,
        parsed.wordCount,
        parsed.contentHash,
        parsed.fullText,
        parsed.vttText,
        actor.id,
        desiredConsent ? 1 : 0,
        effectiveConsentAtMs,
        effectiveConsentPurpose,
        effectiveDisclosureVersion,
        nowMs,
        existing.id,
        existing.version,
      ],
    });
    statements.push({
      sql: `DELETE FROM video_transcript_segments WHERE transcriptId = ? AND ${TRANSCRIPT_COMMIT_EXISTS_SQL}`,
      params: [existing.id, ...guardParams(commitGuard)],
    });
  } else {
    statements.push({
      sql: `INSERT INTO video_transcripts (
              videoId, sourceType, language, version, hasTimestamps,
              cueCount, wordCount, contentHash, fullText, vttText,
              createdByUserId, allowExternalAi, externalAiConsentAt,
              externalAiConsentPurpose, externalAiDisclosureVersion,
              createdAt, updatedAt
            ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        video.id,
        parsed.sourceType,
        parsed.language,
        parsed.hasTimestamps ? 1 : 0,
        parsed.cueCount,
        parsed.wordCount,
        parsed.contentHash,
        parsed.fullText,
        parsed.vttText,
        actor.id,
        desiredConsent ? 1 : 0,
        effectiveConsentAtMs,
        effectiveConsentPurpose,
        effectiveDisclosureVersion,
        nowMs,
        nowMs,
      ],
    });
  }

  if (parsed.segments.length > 0) {
    for (const seg of parsed.segments) {
      statements.push(
        commitGuard
          ? {
              sql: `INSERT INTO video_transcript_segments (
                      transcriptId, videoId, cueIndex, startMs, endMs, text
                    )
                    SELECT id, ?, ?, ?, ?, ?
                    FROM video_transcripts
                    WHERE videoId = ?
                      AND id = ?
                      AND version = ?
                      AND sourceType = ?
                      AND language = ?
                      AND contentHash = ?
                      AND allowExternalAi = ?
                      AND updatedAt = ?`,
              params: [
                video.id,
                seg.cueIndex,
                seg.startMs,
                seg.endMs,
                seg.text,
                video.id,
                ...guardParams(commitGuard),
              ],
            }
          : {
              sql: `INSERT INTO video_transcript_segments (
                      transcriptId, videoId, cueIndex, startMs, endMs, text
                    )
                    SELECT id, ?, ?, ?, ?, ?
                    FROM video_transcripts
                    WHERE videoId = ?`,
              params: [video.id, seg.cueIndex, seg.startMs, seg.endMs, seg.text, video.id],
            }
      );
    }
  }

  statements.push(buildClearSegmentFtsStatement(video.id, commitGuard));
  if (parsed.segments.length > 0) {
    statements.push(
      commitGuard
        ? {
            sql: `INSERT INTO video_transcript_segment_fts (videoId, segmentId, startMs, text)
                  SELECT videoId, id, startMs, text
                  FROM video_transcript_segments
                  WHERE videoId = ?
                    AND ${TRANSCRIPT_COMMIT_EXISTS_SQL}
                  ORDER BY cueIndex ASC`,
            params: [video.id, ...guardParams(commitGuard)],
          }
        : {
            sql: `INSERT INTO video_transcript_segment_fts (videoId, segmentId, startMs, text)
                  SELECT videoId, id, startMs, text
                  FROM video_transcript_segments
                  WHERE videoId = ?
                  ORDER BY cueIndex ASC`,
            params: [video.id],
          }
    );
  }
  statements.push(...buildSyncTranscriptFtsStatements(video.id, parsed.fullText, commitGuard));

  if (existing) {
    statements.push(
      buildCancelActiveAiJobsStatement(
        video.id,
        "TRANSCRIPT_CHANGED",
        "Transcript was replaced before AI generation completed.",
        nowMs,
        commitGuard
      )
    );
  }

  try {
    const batchResults = await raw.batch(statements);
    if (existing && batchResults[0]?.changes !== 1) {
      throw new TranscriptDbError(
        "CONFLICT",
        "Transcript was updated concurrently. Refresh and try again."
      );
    }
  } catch (error) {
    if (error instanceof TranscriptDbError) throw error;
    if (isSqliteUniqueError(error)) {
      throw new TranscriptDbError(
        "CONFLICT",
        "Transcript was updated concurrently. Refresh and try again."
      );
    }
    throw error;
  }

  const [savedRow] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, video.id))
    .limit(1);

  if (!savedRow) {
    throw new Error("Failed to persist transcript record.");
  }

  return {
    unchanged: false,
    transcript: formatTranscriptView(video.publicId, savedRow, true),
  };
}

export async function updateTranscriptExternalAiConsent(
  actor: User,
  publicId: string,
  allowExternalAi: boolean
): Promise<TranscriptDetailsView> {
  const { drizzle: db, raw } = await resolveDbHandle();

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, publicId))
    .limit(1);

  if (!video) {
    throw new TranscriptDbError("NOT_FOUND", "Video not found.");
  }
  if (video.userId !== actor.id) {
    throw new TranscriptDbError("FORBIDDEN", "Only the video owner can update AI consent settings.");
  }
  if (video.status === "blocked") {
    throw new TranscriptDbError(
      "FORBIDDEN",
      "This video is blocked by moderation and cannot be modified."
    );
  }

  const [existing] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, video.id))
    .limit(1);

  if (!existing) {
    throw new TranscriptDbError("NOT_FOUND", "Transcript not found for this video.");
  }

  const now = new Date();
  const nowMs = now.getTime();
  const consentAtMs = allowExternalAi
    ? existing.allowExternalAi
      ? (existing.externalAiConsentAt?.getTime() ?? nowMs)
      : nowMs
    : null;

  const statements: SqlStatement[] = [
    {
      sql: `UPDATE video_transcripts
            SET allowExternalAi = ?,
                externalAiConsentAt = ?,
                externalAiConsentPurpose = ?,
                externalAiDisclosureVersion = ?,
                updatedAt = ?
            WHERE id = ?`,
      params: [
        allowExternalAi ? 1 : 0,
        consentAtMs,
        allowExternalAi ? AI_CONSENT_PURPOSE : null,
        allowExternalAi ? AI_DISCLOSURE_VERSION : null,
        nowMs,
        existing.id,
      ],
    },
  ];

  if (!allowExternalAi) {
    statements.push(
      buildCancelActiveAiJobsStatement(
        video.id,
        "CONSENT_REVOKED",
        "External AI consent was revoked.",
        nowMs
      )
    );
  }

  await raw.batch(statements);

  const [updated] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.id, existing.id))
    .limit(1);

  return formatTranscriptView(video.publicId, updated ?? existing, true);
}

export async function deleteVideoTranscript(
  actor: User,
  publicId: string
): Promise<{ deleted: true; publicId: string }> {
  const { drizzle: db, raw } = await resolveDbHandle();

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, publicId))
    .limit(1);

  if (!video) {
    throw new TranscriptDbError("NOT_FOUND", "Video not found.");
  }
  if (video.userId !== actor.id && actor.role !== "admin") {
    throw new TranscriptDbError("FORBIDDEN", "You do not have permission to delete this transcript.");
  }
  if (video.status === "blocked") {
    throw new TranscriptDbError(
      "FORBIDDEN",
      "This video is blocked by moderation and cannot be modified."
    );
  }

  const batchResults = await raw.batch([
    {
      sql: "DELETE FROM video_transcripts WHERE videoId = ?",
      params: [video.id],
    },
    ...buildSyncTranscriptFtsStatements(video.id, null),
    buildClearSegmentFtsStatement(video.id),
  ]);

  if ((batchResults[0]?.changes ?? 0) === 0) {
    throw new TranscriptDbError("NOT_FOUND", "Transcript not found.");
  }

  return { deleted: true, publicId: video.publicId };
}

export async function getAuthorizedCaptionsPayload(
  videoPublicId: string,
  viewer: User | null
): Promise<{
  vttText: string;
  version: number;
  language: string;
  visibility: Video["visibility"];
  status: Video["status"];
} | null> {
  const { drizzle: db } = await resolveDbHandle();
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  const accessible = assertReadableVideo(video, viewer);

  const [transcript] = await db
    .select({
      vttText: videoTranscripts.vttText,
      hasTimestamps: videoTranscripts.hasTimestamps,
      version: videoTranscripts.version,
      language: videoTranscripts.language,
    })
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, accessible.id))
    .limit(1);

  if (!transcript || !transcript.hasTimestamps || !transcript.vttText) {
    return null;
  }

  return {
    vttText: transcript.vttText,
    version: transcript.version,
    language: transcript.language,
    visibility: accessible.visibility,
    status: accessible.status,
  };
}

/**
 * Verifies active explicit creator consent before sending transcript content to any
 * external AI provider (required regardless of video visibility) and before committing results.
 */
export async function assertExternalAiTranscriptConsent(
  videoPublicId: string
): Promise<{
  videoId: number;
  transcriptId: number;
  transcriptVersion: number;
  contentHash: string;
}> {
  const { drizzle: db } = await resolveDbHandle();
  const [row] = await db
    .select({
      videoId: videos.id,
      videoStatus: videos.status,
      transcriptId: videoTranscripts.id,
      version: videoTranscripts.version,
      contentHash: videoTranscripts.contentHash,
      allowExternalAi: videoTranscripts.allowExternalAi,
      consentAt: videoTranscripts.externalAiConsentAt,
      consentPurpose: videoTranscripts.externalAiConsentPurpose,
      disclosureVersion: videoTranscripts.externalAiDisclosureVersion,
    })
    .from(videos)
    .innerJoin(videoTranscripts, eq(videoTranscripts.videoId, videos.id))
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  if (!row) {
    throw new TranscriptDbError("NOT_FOUND", "Video or transcript not found.");
  }
  if (row.videoStatus === "blocked") {
    throw new TranscriptDbError("FORBIDDEN", "Blocked videos cannot be processed by external AI.");
  }
  if (
    !row.allowExternalAi ||
    !row.consentAt ||
    row.consentPurpose !== AI_CONSENT_PURPOSE ||
    row.disclosureVersion !== AI_DISCLOSURE_VERSION
  ) {
    throw new TranscriptDbError(
      "FORBIDDEN",
      "Explicit creator consent is required before sending transcript content to external AI providers."
    );
  }

  return {
    videoId: row.videoId,
    transcriptId: row.transcriptId,
    transcriptVersion: row.version,
    contentHash: row.contentHash,
  };
}
