import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  AI_CONSENT_PURPOSE,
  AI_DISCLOSURE_VERSION,
  videoAiJobs,
  videoTranscriptSegments,
  videoTranscripts,
  videos,
  type TranscriptSourceType,
  type User,
  type Video,
} from "../drizzle/schema";
import { getDb, type AppDatabase } from "./db";
import {
  parseAndNormalizeTranscript,
  TranscriptValidationError,
  type TranscriptInputFormat,
} from "./transcriptParser";

const SEGMENT_INSERT_BATCH_SIZE = 100; // 100 * 6 bind params stays well under SQLite variable limits

type SqliteTx = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

function syncTranscriptFtsInTx(tx: SqliteTx, videoId: number, fullText: string | null): void {
  tx.run(sql`DELETE FROM video_transcript_fts WHERE videoId = ${videoId}`);
  if (fullText !== null && fullText.length > 0) {
    tx.run(sql`INSERT INTO video_transcript_fts (videoId, fullText) VALUES (${videoId}, ${fullText})`);
  }
}

function clearSegmentFtsInTx(tx: SqliteTx, videoId: number): void {
  tx.run(sql`DELETE FROM video_transcript_segment_fts WHERE videoId = ${videoId}`);
}

function insertSegmentFtsBatchInTx(
  tx: SqliteTx,
  videoId: number,
  rows: Array<{ id: number; startMs: number; text: string }>
): void {
  if (rows.length === 0) return;
  const tuples = sql.join(
    rows.map((r) => sql`(${videoId}, ${r.id}, ${r.startMs}, ${r.text})`),
    sql`, `
  );
  tx.run(
    sql`INSERT INTO video_transcript_segment_fts (videoId, segmentId, startMs, text) VALUES ${tuples}`
  );
}

function cancelActiveAiJobsInTx(
  tx: SqliteTx,
  videoId: number,
  errorCode: string,
  errorMessage: string,
  now: Date
): void {
  tx.update(videoAiJobs)
    .set({
      status: "cancelled",
      errorCode,
      errorMessage,
      leaseOwner: null,
      lockedAt: null,
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(videoAiJobs.videoId, videoId),
        inArray(videoAiJobs.status, ["queued", "processing"])
      )
    )
    .run();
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
  const db = await getDb();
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
  const db = await getDb();

  return db.transaction((tx) => {
    const video = tx
      .select()
      .from(videos)
      .where(eq(videos.publicId, input.publicId))
      .limit(1)
      .all()[0];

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

    const existing = tx
      .select()
      .from(videoTranscripts)
      .where(eq(videoTranscripts.videoId, video.id))
      .limit(1)
      .all()[0];

    const now = new Date();
    const desiredConsent =
      input.allowExternalAi !== undefined
        ? input.allowExternalAi
        : existing
          ? existing.allowExternalAi
          : false;

    const consentFields = desiredConsent
      ? {
          allowExternalAi: true,
          externalAiConsentAt: existing?.allowExternalAi ? (existing.externalAiConsentAt ?? now) : now,
          externalAiConsentPurpose: AI_CONSENT_PURPOSE,
          externalAiDisclosureVersion: AI_DISCLOSURE_VERSION,
        }
      : {
          allowExternalAi: false,
          externalAiConsentAt: null,
          externalAiConsentPurpose: null,
          externalAiDisclosureVersion: null,
        };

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

      const [updatedConsent] = tx
        .update(videoTranscripts)
        .set({ ...consentFields, updatedAt: now })
        .where(eq(videoTranscripts.id, existing.id))
        .returning()
        .all();

      if (!desiredConsent) {
        cancelActiveAiJobsInTx(
          tx,
          video.id,
          "CONSENT_REVOKED",
          "External AI consent was revoked.",
          now
        );
      }

      return {
        unchanged: false,
        transcript: formatTranscriptView(video.publicId, updatedConsent ?? existing, true),
      };
    }

    let savedRow: typeof videoTranscripts.$inferSelect | undefined;

    if (existing) {
      tx.delete(videoTranscriptSegments)
        .where(eq(videoTranscriptSegments.transcriptId, existing.id))
        .run();

      savedRow = tx
        .update(videoTranscripts)
        .set({
          sourceType: parsed.sourceType,
          language: parsed.language,
          version: existing.version + 1,
          hasTimestamps: parsed.hasTimestamps,
          cueCount: parsed.cueCount,
          wordCount: parsed.wordCount,
          contentHash: parsed.contentHash,
          fullText: parsed.fullText,
          vttText: parsed.vttText,
          createdByUserId: actor.id,
          ...consentFields,
          updatedAt: now,
        })
        .where(eq(videoTranscripts.id, existing.id))
        .returning()
        .all()[0];
    } else {
      savedRow = tx
        .insert(videoTranscripts)
        .values({
          videoId: video.id,
          sourceType: parsed.sourceType,
          language: parsed.language,
          version: 1,
          hasTimestamps: parsed.hasTimestamps,
          cueCount: parsed.cueCount,
          wordCount: parsed.wordCount,
          contentHash: parsed.contentHash,
          fullText: parsed.fullText,
          vttText: parsed.vttText,
          createdByUserId: actor.id,
          ...consentFields,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .all()[0];
    }

    if (!savedRow) {
      throw new Error("Failed to persist transcript record.");
    }

    clearSegmentFtsInTx(tx, video.id);
    if (parsed.segments.length > 0) {
      for (let i = 0; i < parsed.segments.length; i += SEGMENT_INSERT_BATCH_SIZE) {
        const chunk = parsed.segments.slice(i, i + SEGMENT_INSERT_BATCH_SIZE).map((seg) => ({
          transcriptId: savedRow.id,
          videoId: video.id,
          cueIndex: seg.cueIndex,
          startMs: seg.startMs,
          endMs: seg.endMs,
          text: seg.text,
        }));
        const inserted = tx
          .insert(videoTranscriptSegments)
          .values(chunk)
          .returning({
            id: videoTranscriptSegments.id,
            startMs: videoTranscriptSegments.startMs,
            text: videoTranscriptSegments.text,
          })
          .all();
        insertSegmentFtsBatchInTx(tx, video.id, inserted);
      }
    }

    syncTranscriptFtsInTx(tx, video.id, parsed.fullText);
    if (existing) {
      cancelActiveAiJobsInTx(
        tx,
        video.id,
        "TRANSCRIPT_CHANGED",
        "Transcript was replaced before AI generation completed.",
        now
      );
    }

    return {
      unchanged: false,
      transcript: formatTranscriptView(video.publicId, savedRow, true),
    };
  });
}

export async function updateTranscriptExternalAiConsent(
  actor: User,
  publicId: string,
  allowExternalAi: boolean
): Promise<TranscriptDetailsView> {
  const db = await getDb();

  return db.transaction((tx) => {
    const video = tx
      .select()
      .from(videos)
      .where(eq(videos.publicId, publicId))
      .limit(1)
      .all()[0];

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

    const existing = tx
      .select()
      .from(videoTranscripts)
      .where(eq(videoTranscripts.videoId, video.id))
      .limit(1)
      .all()[0];

    if (!existing) {
      throw new TranscriptDbError("NOT_FOUND", "Transcript not found for this video.");
    }

    const now = new Date();
    const [updated] = tx
      .update(videoTranscripts)
      .set(
        allowExternalAi
          ? {
              allowExternalAi: true,
              externalAiConsentAt: existing.allowExternalAi ? (existing.externalAiConsentAt ?? now) : now,
              externalAiConsentPurpose: AI_CONSENT_PURPOSE,
              externalAiDisclosureVersion: AI_DISCLOSURE_VERSION,
              updatedAt: now,
            }
          : {
              allowExternalAi: false,
              externalAiConsentAt: null,
              externalAiConsentPurpose: null,
              externalAiDisclosureVersion: null,
              updatedAt: now,
            }
      )
      .where(eq(videoTranscripts.id, existing.id))
      .returning()
      .all();

    if (!allowExternalAi) {
      cancelActiveAiJobsInTx(
        tx,
        video.id,
        "CONSENT_REVOKED",
        "External AI consent was revoked.",
        now
      );
    }

    return formatTranscriptView(video.publicId, updated ?? existing, true);
  });
}

export async function deleteVideoTranscript(
  actor: User,
  publicId: string
): Promise<{ deleted: true; publicId: string }> {
  const db = await getDb();

  return db.transaction((tx) => {
    const video = tx
      .select()
      .from(videos)
      .where(eq(videos.publicId, publicId))
      .limit(1)
      .all()[0];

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

    const deleted = tx
      .delete(videoTranscripts)
      .where(eq(videoTranscripts.videoId, video.id))
      .returning({ id: videoTranscripts.id })
      .all();

    if (deleted.length === 0) {
      throw new TranscriptDbError("NOT_FOUND", "Transcript not found.");
    }

    syncTranscriptFtsInTx(tx, video.id, null);
    clearSegmentFtsInTx(tx, video.id);

    return { deleted: true, publicId: video.publicId };
  });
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
  const db = await getDb();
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
  const db = await getDb();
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
