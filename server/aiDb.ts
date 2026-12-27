import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  AI_ARTIFACT_TYPES,
  AI_CONSENT_PURPOSE,
  AI_DISCLOSURE_VERSION,
  videoAiArtifacts,
  videoAiJobs,
  videoTranscriptSegments,
  videoTranscripts,
  videos,
  type AiArtifactStatus,
  type AiArtifactType,
  type AiJobStatus,
  type User,
  type Video,
  type VideoAiArtifact,
  type VideoAiJob,
  type VideoTranscript,
  type VideoTranscriptSegment,
} from "../drizzle/schema";
import { getAIStatus, resolveAIProvider, type AIProviderId } from "./_core/ai";
import { checkRateLimitDistributed } from "./_core/rateLimit";
import { isSqliteUniqueError, resolveDbHandle, type RawDbClient, type SqlStatement } from "./dbAdapter";
import { assertReadableVideo, TranscriptDbError } from "./transcriptDb";

export const MAX_AI_ENQUEUES_PER_USER_HOUR = 20;
export const MAX_ACTIVE_AI_JOBS_PER_USER = 10;
export const MAX_AI_JOB_ATTEMPTS = 3;
export const DEFAULT_AI_JOB_LEASE_MS = 5 * 60 * 1000;

export class AiDbError extends Error {
  readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT" | "TOO_MANY_REQUESTS";
  constructor(
    code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT" | "TOO_MANY_REQUESTS",
    message: string
  ) {
    super(message);
    this.name = "AiDbError";
    this.code = code;
  }
}

function isSqliteUniqueConstraintError(error: unknown): boolean {
  return isSqliteUniqueError(error);
}

export type ConsentVerifyFailureReason =
  | "LEASE_LOST"
  | "CONSENT_REVOKED"
  | "TRANSCRIPT_CHANGED"
  | "VIDEO_UNAVAILABLE";

export interface VerifiedJobContext {
  video: Video;
  transcript: VideoTranscript;
  segments: VideoTranscriptSegment[];
}

export interface ClaimedAiJob {
  job: VideoAiJob;
  video: Video;
  transcript: VideoTranscript;
  segments: VideoTranscriptSegment[];
}

export interface VideoAiArtifactView {
  publicId: string;
  artifactType: AiArtifactType;
  status: AiArtifactStatus;
  provider: string | null;
  model: string | null;
  transcriptVersion: number;
  transcriptContentHash: string;
  payload: unknown;
  isStale: boolean;
  consentActive: boolean;
  publiclyVisible: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicTranscriptSearchHit {
  videoPublicId: string;
  title: string;
  channelHandle: string;
  channelName: string;
  language: string;
  transcriptVersion: number;
  snippet: string;
}

export interface PaginatedTranscriptSearchHit extends PublicTranscriptSearchHit {
  matchedStartSeconds: number | null;
  matchedCueText: string | null;
}

export interface CreatorTranscriptSearchHit extends PaginatedTranscriptSearchHit {
  visibility: Video["visibility"];
  status: Video["status"];
}

export interface InVideoTranscriptSearchHit {
  cueIndex: number | null;
  startMs: number | null;
  endMs: number | null;
  snippet: string;
}

export interface SafeOwnerJobView {
  publicId: string;
  artifactType: AiArtifactType;
  status: AiJobStatus;
  provider: string | null;
  model: string | null;
  transcriptVersion: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface PublicSafeArtifactView {
  publicId: string;
  artifactType: AiArtifactType;
  status: AiArtifactStatus;
  provider: string | null;
  model: string | null;
  transcriptVersion: number;
  transcriptContentHash: string;
  payload: unknown;
  createdAt: Date;
  updatedAt: Date;
  isStale?: boolean;
  publiclyVisible?: boolean;
}

export interface VideoIntelligenceApiResponse {
  videoPublicId: string;
  isOwner: boolean;
  aiConfigured: boolean;
  askAiEnabled: boolean;
  hasTranscript: boolean;
  hasTimestamps: boolean;
  currentTranscriptVersion: number | null;
  consentActive?: boolean;
  artifacts: PublicSafeArtifactView[];
  jobs: SafeOwnerJobView[];
}

export type BatchArtifactSkipReason = "already_fresh" | "already_queued";

export interface BatchEnqueueResult {
  queued: SafeOwnerJobView[];
  skipped: Array<{ artifactType: AiArtifactType; reason: BatchArtifactSkipReason }>;
}

function evaluateConsentStatus(
  video: Video | undefined,
  transcript: VideoTranscript | undefined,
  expectedSnapshot?: {
    transcriptId: number;
    transcriptVersion: number;
    contentHash: string;
  }
):
  | { ok: true; video: Video; transcript: VideoTranscript }
  | { ok: false; reason: Exclude<ConsentVerifyFailureReason, "LEASE_LOST">; message: string } {
  if (!video || video.status === "blocked" || video.status !== "ready") {
    return {
      ok: false,
      reason: "VIDEO_UNAVAILABLE",
      message: "Video is unavailable for external AI processing.",
    };
  }
  if (!transcript) {
    return {
      ok: false,
      reason: "TRANSCRIPT_CHANGED",
      message: "Active transcript no longer exists.",
    };
  }
  if (
    expectedSnapshot &&
    (transcript.id !== expectedSnapshot.transcriptId ||
      transcript.version !== expectedSnapshot.transcriptVersion ||
      transcript.contentHash !== expectedSnapshot.contentHash)
  ) {
    return {
      ok: false,
      reason: "TRANSCRIPT_CHANGED",
      message: "Transcript changed during processing; old job output was discarded.",
    };
  }
  if (
    !transcript.allowExternalAi ||
    !transcript.externalAiConsentAt ||
    transcript.externalAiConsentPurpose !== AI_CONSENT_PURPOSE ||
    transcript.externalAiDisclosureVersion !== AI_DISCLOSURE_VERSION
  ) {
    return {
      ok: false,
      reason: "CONSENT_REVOKED",
      message:
        "Explicit creator external AI consent is required and was not enabled or has been revoked.",
    };
  }

  return { ok: true, video, transcript };
}

/**
 * Queues a background AI artifact generation job after enforcing creator ownership,
 * video readiness, active consent + disclosure checks, rate limits, and duplicate job locks.
 */
export async function enqueueAiArtifactJob(
  actor: User,
  input: {
    videoPublicId: string;
    artifactType: AiArtifactType;
    preferredProvider?: AIProviderId;
    requireConfiguredProvider?: boolean;
    bypassRateLimit?: boolean;
  }
): Promise<VideoAiJob> {
  if (!input.bypassRateLimit) {
    const rate = await checkRateLimitDistributed(`user:${actor.id}`, {
      keyPrefix: "ai-job-enqueue",
      maxRequests: MAX_AI_ENQUEUES_PER_USER_HOUR,
      windowMs: 60 * 60 * 1000,
    });
    if (!rate.allowed) {
      throw new AiDbError(
        "TOO_MANY_REQUESTS",
        "Hourly AI generation limit reached. Please wait before queuing more jobs."
      );
    }
  }

  const { drizzle: db } = await resolveDbHandle();

  try {
    const [video] = await db
      .select()
      .from(videos)
      .where(eq(videos.publicId, input.videoPublicId))
      .limit(1);

    if (!video) {
      throw new AiDbError("NOT_FOUND", "Video not found.");
    }
    if (video.userId !== actor.id) {
      throw new AiDbError("FORBIDDEN", "Only the video creator can generate AI artifacts.");
    }
    if (video.status === "blocked") {
      throw new AiDbError("FORBIDDEN", "Blocked videos cannot be processed by AI.");
    }
    if (video.status !== "ready") {
      throw new AiDbError("BAD_REQUEST", "Video must finish processing before AI generation.");
    }

    const [transcript] = await db
      .select()
      .from(videoTranscripts)
      .where(eq(videoTranscripts.videoId, video.id))
      .limit(1);

    if (!transcript) {
      throw new AiDbError(
        "BAD_REQUEST",
        "Upload or paste a transcript before generating AI artifacts."
      );
    }

    const consentCheck = evaluateConsentStatus(video, transcript);
    if (!consentCheck.ok) {
      throw new AiDbError("FORBIDDEN", consentCheck.message);
    }

    const requiresExternalProvider = !(
      input.artifactType === "chapters" && !transcript.hasTimestamps
    );
    if (
      input.requireConfiguredProvider &&
      requiresExternalProvider &&
      !resolveAIProvider(input.preferredProvider)
    ) {
      throw new AiDbError(
        "BAD_REQUEST",
        input.preferredProvider
          ? `Requested AI provider (${input.preferredProvider}) is not configured.`
          : "No external AI provider is configured."
      );
    }

    const activeUserJobs = await db
      .select({ id: videoAiJobs.id })
      .from(videoAiJobs)
      .where(
        and(
          eq(videoAiJobs.requestedByUserId, actor.id),
          inArray(videoAiJobs.status, ["queued", "processing"])
        )
      );

    if (activeUserJobs.length >= MAX_ACTIVE_AI_JOBS_PER_USER) {
      throw new AiDbError(
        "TOO_MANY_REQUESTS",
        `You already have ${MAX_ACTIVE_AI_JOBS_PER_USER} active AI generation jobs in progress.`
      );
    }

    const [existingActive] = await db
      .select()
      .from(videoAiJobs)
      .where(
        and(
          eq(videoAiJobs.videoId, video.id),
          eq(videoAiJobs.artifactType, input.artifactType),
          inArray(videoAiJobs.status, ["queued", "processing"])
        )
      )
      .limit(1);

    if (existingActive) {
      throw new AiDbError(
        "CONFLICT",
        `A ${input.artifactType} job is already queued or running for this video.`
      );
    }

    const now = new Date();
    const [created] = await db
      .insert(videoAiJobs)
      .values({
        publicId: nanoid(16),
        videoId: video.id,
        transcriptId: transcript.id,
        requestedByUserId: actor.id,
        artifactType: input.artifactType,
        transcriptVersion: transcript.version,
        transcriptContentHash: transcript.contentHash,
        status: "queued",
        provider: input.preferredProvider ?? null,
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to enqueue AI job.");
    }

    return created;
  } catch (error) {
    if (error instanceof AiDbError) throw error;
    if (isSqliteUniqueConstraintError(error)) {
      throw new AiDbError(
        "CONFLICT",
        `A ${input.artifactType} job is already queued or running for this video.`
      );
    }
    throw error;
  }
}

async function claimCandidateAiJob(
  candidate: VideoAiJob | undefined,
  leaseOwner: string
): Promise<ClaimedAiJob | null> {
  if (!candidate) {
    return null;
  }

  const { drizzle: db } = await resolveDbHandle();
  const now = new Date();
  const [claimed] = await db
    .update(videoAiJobs)
    .set({
      status: "processing",
      leaseOwner,
      lockedAt: now,
      startedAt: candidate.startedAt ?? now,
      attempts: candidate.attempts + 1,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
    })
    .where(and(eq(videoAiJobs.id, candidate.id), eq(videoAiJobs.status, "queued")))
    .returning();

  if (!claimed) {
    return null;
  }

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.id, claimed.videoId))
    .limit(1);

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.id, claimed.transcriptId))
    .limit(1);

  if (!video || !transcript) {
    await db
      .update(videoAiJobs)
      .set({
        status: "cancelled",
        errorCode: "TRANSCRIPT_CHANGED",
        errorMessage: "Referenced video or transcript no longer exists.",
        leaseOwner: null,
        lockedAt: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(and(eq(videoAiJobs.id, claimed.id), eq(videoAiJobs.leaseOwner, leaseOwner)));
    return null;
  }

  const segments = transcript.hasTimestamps
    ? await db
        .select()
        .from(videoTranscriptSegments)
        .where(eq(videoTranscriptSegments.transcriptId, transcript.id))
        .orderBy(asc(videoTranscriptSegments.cueIndex))
    : [];

  return { job: claimed, video, transcript, segments };
}

/**
 * Atomically claims the oldest queued job under the provided leaseOwner token.
 */
export async function claimNextQueuedAiJob(
  leaseOwner: string,
  maxAttempts: number = MAX_AI_JOB_ATTEMPTS
): Promise<ClaimedAiJob | null> {
  const { drizzle: db } = await resolveDbHandle();

  const [candidate] = await db
    .select()
    .from(videoAiJobs)
    .where(and(eq(videoAiJobs.status, "queued"), lt(videoAiJobs.attempts, maxAttempts)))
    .orderBy(asc(videoAiJobs.createdAt), asc(videoAiJobs.id))
    .limit(1);

  return claimCandidateAiJob(candidate, leaseOwner);
}

/**
 * Atomically claims a specific queued job by publicId (used by Cloudflare Queue consumers).
 */
export async function claimQueuedAiJobByPublicId(
  jobPublicId: string,
  leaseOwner: string,
  maxAttempts: number = MAX_AI_JOB_ATTEMPTS
): Promise<ClaimedAiJob | null> {
  const { drizzle: db } = await resolveDbHandle();

  const [candidate] = await db
    .select()
    .from(videoAiJobs)
    .where(
      and(
        eq(videoAiJobs.publicId, jobPublicId),
        eq(videoAiJobs.status, "queued"),
        lt(videoAiJobs.attempts, maxAttempts)
      )
    )
    .limit(1);

  return claimCandidateAiJob(candidate, leaseOwner);
}

/**
 * Re-verifies active lease ownership, video readiness, active consent, disclosure version,
 * and transcript version/hash immediately before each external AI provider request.
 */
export async function verifyJobBeforeProviderRequest(
  jobId: number,
  leaseOwner: string
): Promise<
  | ({ ok: true } & VerifiedJobContext)
  | { ok: false; reason: ConsentVerifyFailureReason; message: string }
> {
  const { drizzle: db } = await resolveDbHandle();

  const [job] = await db
    .select()
    .from(videoAiJobs)
    .where(eq(videoAiJobs.id, jobId))
    .limit(1);

  if (!job) {
    return {
      ok: false,
      reason: "LEASE_LOST",
      message: "Worker job record no longer exists.",
    };
  }
  if (job.status === "cancelled") {
    return {
      ok: false,
      reason: job.errorCode === "TRANSCRIPT_CHANGED" ? "TRANSCRIPT_CHANGED" : "CONSENT_REVOKED",
      message: job.errorMessage ?? "AI generation job was cancelled.",
    };
  }
  if (job.status !== "processing" || job.leaseOwner !== leaseOwner) {
    return {
      ok: false,
      reason: "LEASE_LOST",
      message: "Worker no longer owns an active processing lease for this job.",
    };
  }

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.id, job.videoId))
    .limit(1);

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, job.videoId))
    .limit(1);

  const consent = evaluateConsentStatus(video, transcript, {
    transcriptId: job.transcriptId,
    transcriptVersion: job.transcriptVersion,
    contentHash: job.transcriptContentHash,
  });

  if (!consent.ok) {
    return consent;
  }

  const segments = consent.transcript.hasTimestamps
    ? await db
        .select()
        .from(videoTranscriptSegments)
        .where(eq(videoTranscriptSegments.transcriptId, consent.transcript.id))
        .orderBy(asc(videoTranscriptSegments.cueIndex))
    : [];

  return {
    ok: true,
    video: consent.video,
    transcript: consent.transcript,
    segments,
  };
}

export async function renewAiJobLease(jobId: number, leaseOwner: string): Promise<boolean> {
  const { drizzle: db } = await resolveDbHandle();
  const now = new Date();
  const updated = await db
    .update(videoAiJobs)
    .set({ lockedAt: now, updatedAt: now })
    .where(
      and(
        eq(videoAiJobs.id, jobId),
        eq(videoAiJobs.status, "processing"),
        eq(videoAiJobs.leaseOwner, leaseOwner)
      )
    )
    .returning({ id: videoAiJobs.id });
  return updated.length > 0;
}

/**
 * Atomically verifies worker lease ownership, active consent, and transcript version/hash,
 * persists the validated artifact, and marks the job completed in one SQLite transaction.
 */
export async function commitCompletedAiArtifact(input: {
  jobId: number;
  leaseOwner: string;
  artifactStatus: AiArtifactStatus;
  provider: string | null;
  model: string | null;
  payloadJson: string;
}): Promise<
  | { committed: true; artifactPublicId: string }
  | { committed: false; reason: ConsentVerifyFailureReason; message: string }
> {
  const { drizzle: db, raw } = await resolveDbHandle();

  const [job] = await db
    .select()
    .from(videoAiJobs)
    .where(eq(videoAiJobs.id, input.jobId))
    .limit(1);

  if (!job) {
    return {
      committed: false,
      reason: "LEASE_LOST",
      message: "Job record no longer exists before completion.",
    };
  }
  if (job.status === "cancelled") {
    return {
      committed: false,
      reason: job.errorCode === "TRANSCRIPT_CHANGED" ? "TRANSCRIPT_CHANGED" : "CONSENT_REVOKED",
      message: job.errorMessage ?? "AI generation job was cancelled.",
    };
  }
  if (job.status !== "processing" || job.leaseOwner !== input.leaseOwner) {
    return {
      committed: false,
      reason: "LEASE_LOST",
      message: "Job lease expired or ownership changed before completion.",
    };
  }

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.id, job.videoId))
    .limit(1);

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, job.videoId))
    .limit(1);

  const now = new Date();
  const nowMs = now.getTime();
  const consent = evaluateConsentStatus(video, transcript, {
    transcriptId: job.transcriptId,
    transcriptVersion: job.transcriptVersion,
    contentHash: job.transcriptContentHash,
  });

  if (!consent.ok) {
    await db
      .update(videoAiJobs)
      .set({
        status: "cancelled",
        errorCode: consent.reason,
        errorMessage: consent.message,
        leaseOwner: null,
        lockedAt: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(videoAiJobs.id, job.id),
          eq(videoAiJobs.status, "processing"),
          eq(videoAiJobs.leaseOwner, input.leaseOwner)
        )
      );

    return {
      committed: false,
      reason: consent.reason,
      message: consent.message,
    };
  }

  const artifactPublicId = nanoid(16);
  const batchResults = await raw.batch([
    {
      sql: `UPDATE video_ai_jobs
            SET status = 'completed',
                provider = ?,
                model = ?,
                errorCode = NULL,
                errorMessage = NULL,
                leaseOwner = NULL,
                lockedAt = NULL,
                completedAt = ?,
                updatedAt = ?
            WHERE id = ?
              AND status = 'processing'
              AND leaseOwner = ?`,
      params: [input.provider, input.model, nowMs, nowMs, job.id, input.leaseOwner],
    },
    {
      sql: `INSERT INTO video_ai_artifacts (
              publicId, videoId, transcriptId, artifactType, transcriptVersion,
              transcriptContentHash, status, provider, model, payloadJson,
              generatedByUserId, createdAt, updatedAt
            )
            SELECT
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM (SELECT 1)
            WHERE changes() = 1
            ON CONFLICT(videoId, artifactType) DO UPDATE SET
              transcriptId = excluded.transcriptId,
              transcriptVersion = excluded.transcriptVersion,
              transcriptContentHash = excluded.transcriptContentHash,
              status = excluded.status,
              provider = excluded.provider,
              model = excluded.model,
              payloadJson = excluded.payloadJson,
              generatedByUserId = excluded.generatedByUserId,
              updatedAt = excluded.updatedAt`,
      params: [
        artifactPublicId,
        consent.video.id,
        consent.transcript.id,
        job.artifactType,
        consent.transcript.version,
        consent.transcript.contentHash,
        input.artifactStatus,
        input.provider,
        input.model,
        input.payloadJson,
        job.requestedByUserId,
        nowMs,
        nowMs,
      ],
    },
  ]);

  if (batchResults[0]?.changes !== 1) {
    return {
      committed: false,
      reason: "LEASE_LOST",
      message: "Job lease expired or ownership changed before completion.",
    };
  }

  const [savedArtifact] = await db
    .select({ publicId: videoAiArtifacts.publicId })
    .from(videoAiArtifacts)
    .where(
      and(
        eq(videoAiArtifacts.videoId, consent.video.id),
        eq(videoAiArtifacts.artifactType, job.artifactType)
      )
    )
    .limit(1);

  return {
    committed: true,
    artifactPublicId: savedArtifact?.publicId ?? artifactPublicId,
  };
}

/**
 * Transitions a worker-owned job to cancelled, failed, or back to queued (only if lease matches).
 */
export async function finishOrRequeueOwnedAiJob(input: {
  jobId: number;
  leaseOwner: string;
  targetStatus: Extract<AiJobStatus, "queued" | "failed" | "cancelled">;
  errorCode: string;
  errorMessage: string;
  provider?: string | null;
  model?: string | null;
}): Promise<boolean> {
  const { drizzle: db } = await resolveDbHandle();
  const now = new Date();
  const updated = await db
    .update(videoAiJobs)
    .set({
      status: input.targetStatus,
      ...(input.provider !== undefined ? { provider: input.provider } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
      leaseOwner: null,
      lockedAt: null,
      completedAt: input.targetStatus === "queued" ? null : now,
      updatedAt: now,
    })
    .where(
      and(
        eq(videoAiJobs.id, input.jobId),
        eq(videoAiJobs.status, "processing"),
        eq(videoAiJobs.leaseOwner, input.leaseOwner)
      )
    )
    .returning({ id: videoAiJobs.id });

  return updated.length > 0;
}

/**
 * Recovers stale "processing" jobs whose worker lease expired (e.g. after server crash/restart).
 */
export async function recoverStaleProcessingAiJobs(
  staleAfterMs: number = DEFAULT_AI_JOB_LEASE_MS,
  maxAttempts: number = MAX_AI_JOB_ATTEMPTS
): Promise<{ requeued: number; failed: number }> {
  const { drizzle: db, raw } = await resolveDbHandle();
  const cutoff = new Date(Date.now() - Math.max(0, staleAfterMs));
  const nowMs = Date.now();

  const stale = await db
    .select()
    .from(videoAiJobs)
    .where(
      and(
        eq(videoAiJobs.status, "processing"),
        or(sql`${videoAiJobs.lockedAt} IS NULL`, lt(videoAiJobs.lockedAt, cutoff))
      )
    );

  if (stale.length === 0) {
    return { requeued: 0, failed: 0 };
  }

  const statements: SqlStatement[] = [];
  const outcomes: Array<"requeued" | "failed"> = [];

  for (const job of stale) {
    if (job.attempts < maxAttempts) {
      outcomes.push("requeued");
      statements.push({
        sql: `UPDATE video_ai_jobs
              SET status = 'queued',
                  leaseOwner = NULL,
                  lockedAt = NULL,
                  errorCode = 'RECOVERED_AFTER_RESTART',
                  errorMessage = 'Job recovered for retry after worker interruption.',
                  updatedAt = ?
              WHERE id = ?
                AND status = 'processing'`,
        params: [nowMs, job.id],
      });
    } else {
      outcomes.push("failed");
      statements.push({
        sql: `UPDATE video_ai_jobs
              SET status = 'failed',
                  leaseOwner = NULL,
                  lockedAt = NULL,
                  errorCode = 'INTERRUPTED_MAX_ATTEMPTS',
                  errorMessage = 'AI job exceeded maximum attempts after interruption.',
                  completedAt = ?,
                  updatedAt = ?
              WHERE id = ?
                AND status = 'processing'`,
        params: [nowMs, nowMs, job.id],
      });
    }
  }

  const batchResults = await raw.batch(statements);
  let requeued = 0;
  let failed = 0;
  for (let i = 0; i < batchResults.length; i += 1) {
    if ((batchResults[i]?.changes ?? 0) > 0) {
      if (outcomes[i] === "requeued") requeued += 1;
      else failed += 1;
    }
  }

  return { requeued, failed };
}

function parseStoredPayload(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Reads AI artifacts with strict visibility, consent, and version/hash checks.
 * Non-owners NEVER see stale artifacts or artifacts whose external AI consent is currently revoked.
 * Video creators can still inspect and explicitly delete their stored/revoked/stale artifacts.
 */
export async function getVideoAiArtifactsForViewer(
  videoPublicId: string,
  viewer: User | null
): Promise<{
  videoPublicId: string;
  isOwner: boolean;
  consentActive: boolean;
  currentTranscriptVersion: number | null;
  artifacts: VideoAiArtifactView[];
}> {
  const { drizzle: db } = await resolveDbHandle();
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  let accessible: Video;
  try {
    accessible = assertReadableVideo(video, viewer);
  } catch (err) {
    if (err instanceof TranscriptDbError) {
      throw new AiDbError(err.code, err.message);
    }
    throw err;
  }

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, accessible.id))
    .limit(1);

  const consentActive = Boolean(
    transcript &&
      transcript.allowExternalAi &&
      transcript.externalAiConsentAt &&
      transcript.externalAiConsentPurpose === AI_CONSENT_PURPOSE &&
      transcript.externalAiDisclosureVersion === AI_DISCLOSURE_VERSION
  );

  const rows: VideoAiArtifact[] = await db
    .select()
    .from(videoAiArtifacts)
    .where(eq(videoAiArtifacts.videoId, accessible.id))
    .orderBy(asc(videoAiArtifacts.artifactType));

  const isOwner = Boolean(viewer && viewer.id === accessible.userId);
  const views: VideoAiArtifactView[] = [];

  for (const row of rows) {
    const isStale =
      !transcript ||
      row.transcriptId !== transcript.id ||
      row.transcriptVersion !== transcript.version ||
      row.transcriptContentHash !== transcript.contentHash;
    const publiclyVisible = !isStale && consentActive && accessible.status === "ready";

    if (!isOwner && !publiclyVisible) {
      continue;
    }

    views.push({
      publicId: row.publicId,
      artifactType: row.artifactType,
      status: row.status,
      provider: row.provider ?? null,
      model: row.model ?? null,
      transcriptVersion: row.transcriptVersion,
      transcriptContentHash: row.transcriptContentHash,
      payload: parseStoredPayload(row.payloadJson),
      isStale,
      consentActive,
      publiclyVisible,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }

  return {
    videoPublicId: accessible.publicId,
    isOwner,
    consentActive,
    currentTranscriptVersion: transcript?.version ?? null,
    artifacts: views,
  };
}

export async function deleteVideoAiArtifacts(
  actor: User,
  videoPublicId: string,
  artifactType?: AiArtifactType
): Promise<{ deletedCount: number }> {
  const { drizzle: db } = await resolveDbHandle();

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  if (!video) {
    throw new AiDbError("NOT_FOUND", "Video not found.");
  }
  if (video.userId !== actor.id && actor.role !== "admin") {
    throw new AiDbError("FORBIDDEN", "Only the creator or admin can delete AI artifacts.");
  }
  if (video.status === "blocked") {
    throw new AiDbError("FORBIDDEN", "Blocked videos cannot be modified.");
  }

  const whereClause = artifactType
    ? and(eq(videoAiArtifacts.videoId, video.id), eq(videoAiArtifacts.artifactType, artifactType))
    : eq(videoAiArtifacts.videoId, video.id);

  const deleted = await db
    .delete(videoAiArtifacts)
    .where(whereClause)
    .returning({ id: videoAiArtifacts.id });

  return { deletedCount: deleted.length };
}

export async function listVideoAiJobsForOwner(
  actor: User,
  videoPublicId: string
): Promise<VideoAiJob[]> {
  const { drizzle: db } = await resolveDbHandle();
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  if (!video) {
    throw new AiDbError("NOT_FOUND", "Video not found.");
  }
  if (video.userId !== actor.id && actor.role !== "admin") {
    throw new AiDbError("FORBIDDEN", "Only the video creator can view AI jobs.");
  }

  return db
    .select()
    .from(videoAiJobs)
    .where(eq(videoAiJobs.videoId, video.id))
    .orderBy(desc(videoAiJobs.createdAt), desc(videoAiJobs.id))
    .limit(25);
}

/**
 * Extracts sanitized alphanumeric search tokens (no FTS operators/punctuation).
 */
export function extractSafeSearchTokens(rawQuery: string, maxTokens = 10): string[] {
  const tokens = rawQuery.match(/[\p{L}\p{N}]+/gu);
  if (!tokens || tokens.length === 0) {
    return [];
  }

  const cleanTokens: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const clipped = token.slice(0, 48).toLowerCase();
    if (!clipped || seen.has(clipped)) continue;
    seen.add(clipped);
    cleanTokens.push(clipped);
    if (cleanTokens.length >= maxTokens) break;
  }
  return cleanTokens;
}

/**
 * Sanitizes raw user search input into safe quoted FTS5 AND terms so FTS operators
 * or malformed syntax can never cause SQL errors or injection.
 */
export function buildSafeFts5MatchQuery(rawQuery: string): string | null {
  const tokens = extractSafeSearchTokens(rawQuery, 10);
  return tokens.length > 0 ? tokens.map((t) => `"${t}"`).join(" ") : null;
}

/**
 * Sanitizes raw user query tokens into safe quoted FTS5 OR terms for segment BM25 ranking.
 */
export function buildSafeFts5OrQuery(rawQuery: string, maxTokens = 12): string | null {
  const tokens = extractSafeSearchTokens(rawQuery, maxTokens);
  return tokens.length > 0 ? tokens.map((t) => `"${t}"`).join(" OR ") : null;
}

/**
 * Searches public, ready video transcripts via SQLite FTS5 with parameterized bindings.
 * Unlisted, private, blocked, and processing transcripts are strictly excluded.
 */
export async function searchPublicTranscriptsFts(
  rawQuery: string,
  options: { limit?: number; offset?: number } = {}
): Promise<PublicTranscriptSearchHit[]> {
  const ftsQuery = buildSafeFts5MatchQuery(rawQuery);
  if (!ftsQuery) {
    return [];
  }

  const { raw } = await resolveDbHandle();

  const limit = Math.min(50, Math.max(1, options.limit ?? 20));
  const offset = Math.max(0, options.offset ?? 0);

  return raw.all<PublicTranscriptSearchHit>(
    `
    SELECT
      v.publicId AS videoPublicId,
      v.title AS title,
      c.handle AS channelHandle,
      c.displayName AS channelName,
      vt.language AS language,
      vt.version AS transcriptVersion,
      snippet(video_transcript_fts, 1, '[', ']', '...', 18) AS snippet
    FROM video_transcript_fts
    INNER JOIN videos v ON v.id = video_transcript_fts.videoId
    INNER JOIN channels c ON c.userId = v.userId
    INNER JOIN video_transcripts vt ON vt.videoId = v.id
    WHERE video_transcript_fts MATCH ?
      AND v.visibility = 'public'
      AND v.status = 'ready'
    ORDER BY bm25(video_transcript_fts) ASC, v.createdAt DESC
    LIMIT ? OFFSET ?
  `,
    [ftsQuery, limit, offset]
  );
}

async function findTopSegmentMatchForVideo(
  raw: RawDbClient,
  videoId: number,
  andQuery: string,
  orQuery: string | null
): Promise<{ startMs: number; snippet: string } | null> {
  const sqlQuery = `
    SELECT
      startMs AS startMs,
      snippet(video_transcript_segment_fts, 3, '[', ']', '...', 18) AS snippet
    FROM video_transcript_segment_fts
    WHERE videoId = ?
      AND video_transcript_segment_fts MATCH ?
    ORDER BY bm25(video_transcript_segment_fts) ASC, startMs ASC
    LIMIT 1
  `;

  const exactHit = await raw.get<{ startMs: number; snippet: string }>(sqlQuery, [videoId, andQuery]);
  if (exactHit) return exactHit;

  if (orQuery && orQuery !== andQuery) {
    const broadHit = await raw.get<{ startMs: number; snippet: string }>(sqlQuery, [videoId, orQuery]);
    if (broadHit) return broadHit;
  }

  return null;
}

/**
 * Global public transcript discovery returning BM25-ranked matches, matched cue timestamps
 * via segment-level FTS5, and bounded offset pagination.
 */
export async function searchPublicTranscriptsPaginated(
  rawQuery: string,
  options: { limit?: number; offset?: number } = {}
): Promise<{
  items: PaginatedTranscriptSearchHit[];
  hasMore: boolean;
  nextOffset: number | null;
}> {
  const andQuery = buildSafeFts5MatchQuery(rawQuery);
  if (!andQuery) {
    return { items: [], hasMore: false, nextOffset: null };
  }
  const orQuery = buildSafeFts5OrQuery(rawQuery);

  const { raw } = await resolveDbHandle();

  const limit = Math.min(30, Math.max(1, options.limit ?? 15));
  const offset = Math.max(0, options.offset ?? 0);

  const rows = await raw.all<
    PublicTranscriptSearchHit & { videoInternalId: number; hasTimestamps: number }
  >(
    `
    SELECT
      v.id AS videoInternalId,
      v.publicId AS videoPublicId,
      v.title AS title,
      c.handle AS channelHandle,
      c.displayName AS channelName,
      vt.language AS language,
      vt.version AS transcriptVersion,
      vt.hasTimestamps AS hasTimestamps,
      snippet(video_transcript_fts, 1, '[', ']', '...', 18) AS snippet
    FROM video_transcript_fts
    INNER JOIN videos v ON v.id = video_transcript_fts.videoId
    INNER JOIN channels c ON c.userId = v.userId
    INNER JOIN video_transcripts vt ON vt.videoId = v.id
    WHERE video_transcript_fts MATCH ?
      AND v.visibility = 'public'
      AND v.status = 'ready'
    ORDER BY bm25(video_transcript_fts) ASC, v.createdAt DESC
    LIMIT ? OFFSET ?
  `,
    [andQuery, limit + 1, offset]
  );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const items: PaginatedTranscriptSearchHit[] = await Promise.all(
    pageRows.map(async (row) => {
      const segHit = row.hasTimestamps
        ? await findTopSegmentMatchForVideo(raw, row.videoInternalId, andQuery, orQuery)
        : null;
      return {
        videoPublicId: row.videoPublicId,
        title: row.title,
        channelHandle: row.channelHandle,
        channelName: row.channelName,
        language: row.language,
        transcriptVersion: row.transcriptVersion,
        snippet: row.snippet,
        matchedStartSeconds: segHit ? Math.max(0, Math.floor(segHit.startMs / 1000)) : null,
        matchedCueText: segHit ? segHit.snippet : null,
      };
    })
  );

  return {
    items,
    hasMore,
    nextOffset: hasMore ? offset + items.length : null,
  };
}

/**
 * Searches a creator's own non-blocked videos (public, unlisted, private) using FTS5.
 */
export async function searchOwnerTranscriptsFts(
  actor: User,
  rawQuery: string,
  options: { limit?: number; offset?: number } = {}
): Promise<{
  items: CreatorTranscriptSearchHit[];
  hasMore: boolean;
  nextOffset: number | null;
}> {
  const andQuery = buildSafeFts5MatchQuery(rawQuery);
  if (!andQuery) {
    return { items: [], hasMore: false, nextOffset: null };
  }
  const orQuery = buildSafeFts5OrQuery(rawQuery);

  const { raw } = await resolveDbHandle();

  const limit = Math.min(30, Math.max(1, options.limit ?? 15));
  const offset = Math.max(0, options.offset ?? 0);

  const rows = await raw.all<
    CreatorTranscriptSearchHit & { videoInternalId: number; hasTimestamps: number }
  >(
    `
    SELECT
      v.id AS videoInternalId,
      v.publicId AS videoPublicId,
      v.title AS title,
      v.visibility AS visibility,
      v.status AS status,
      c.handle AS channelHandle,
      c.displayName AS channelName,
      vt.language AS language,
      vt.version AS transcriptVersion,
      vt.hasTimestamps AS hasTimestamps,
      snippet(video_transcript_fts, 1, '[', ']', '...', 18) AS snippet
    FROM video_transcript_fts
    INNER JOIN videos v ON v.id = video_transcript_fts.videoId
    INNER JOIN channels c ON c.userId = v.userId
    INNER JOIN video_transcripts vt ON vt.videoId = v.id
    WHERE video_transcript_fts MATCH ?
      AND v.userId = ?
      AND v.status != 'blocked'
    ORDER BY bm25(video_transcript_fts) ASC, v.createdAt DESC
    LIMIT ? OFFSET ?
  `,
    [andQuery, actor.id, limit + 1, offset]
  );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const items: CreatorTranscriptSearchHit[] = await Promise.all(
    pageRows.map(async (row) => {
      const segHit = row.hasTimestamps
        ? await findTopSegmentMatchForVideo(raw, row.videoInternalId, andQuery, orQuery)
        : null;
      return {
        videoPublicId: row.videoPublicId,
        title: row.title,
        visibility: row.visibility,
        status: row.status,
        channelHandle: row.channelHandle,
        channelName: row.channelName,
        language: row.language,
        transcriptVersion: row.transcriptVersion,
        snippet: row.snippet,
        matchedStartSeconds: segHit ? Math.max(0, Math.floor(segHit.startMs / 1000)) : null,
        matchedCueText: segHit ? segHit.snippet : null,
      };
    })
  );

  return {
    items,
    hasMore,
    nextOffset: hasMore ? offset + items.length : null,
  };
}

/**
 * In-video transcript search respecting full readability rules (private, unlisted, blocked, processing).
 */
export async function searchSingleVideoTranscriptCues(
  videoPublicId: string,
  rawQuery: string,
  viewer: User | null,
  options: { limit?: number; offset?: number } = {}
): Promise<{
  hasTimestamps: boolean;
  items: InVideoTranscriptSearchHit[];
  hasMore: boolean;
  nextOffset: number | null;
}> {
  const { drizzle: db, raw } = await resolveDbHandle();
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  let accessible: Video;
  try {
    accessible = assertReadableVideo(video, viewer);
  } catch (err) {
    if (err instanceof TranscriptDbError) {
      throw new AiDbError(err.code, err.message);
    }
    throw err;
  }

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, accessible.id))
    .limit(1);

  if (!transcript) {
    return { hasTimestamps: false, items: [], hasMore: false, nextOffset: null };
  }

  const tokens = extractSafeSearchTokens(rawQuery, 10);
  if (tokens.length === 0) {
    return {
      hasTimestamps: transcript.hasTimestamps,
      items: [],
      hasMore: false,
      nextOffset: null,
    };
  }

  const limit = Math.min(30, Math.max(1, options.limit ?? 20));
  const offset = Math.max(0, options.offset ?? 0);

  if (transcript.hasTimestamps) {
    const andQuery = tokens.map((t) => `"${t}"`).join(" ");
    const cueSql = `
      SELECT
        s.cueIndex AS cueIndex,
        s.startMs AS startMs,
        s.endMs AS endMs,
        snippet(video_transcript_segment_fts, 3, '[', ']', '...', 18) AS snippet
      FROM video_transcript_segment_fts
      INNER JOIN video_transcript_segments s ON s.id = video_transcript_segment_fts.segmentId
      WHERE video_transcript_segment_fts.videoId = ?
        AND video_transcript_segment_fts MATCH ?
      ORDER BY bm25(video_transcript_segment_fts) ASC, s.cueIndex ASC
      LIMIT ? OFFSET ?
    `;

    let rows = await raw.all<InVideoTranscriptSearchHit>(cueSql, [
      accessible.id,
      andQuery,
      limit + 1,
      offset,
    ]);
    if (rows.length === 0 && tokens.length > 1) {
      let useOrFallback = offset === 0;
      if (!useOrFallback) {
        const andExists = await raw.get<{ found: number }>(
          `
          SELECT 1 AS found
          FROM video_transcript_segment_fts
          WHERE video_transcript_segment_fts.videoId = ?
            AND video_transcript_segment_fts MATCH ?
          LIMIT 1
        `,
          [accessible.id, andQuery]
        );
        useOrFallback = !andExists;
      }

      if (useOrFallback) {
        const orQuery = tokens.map((t) => `"${t}"`).join(" OR ");
        rows = await raw.all<InVideoTranscriptSearchHit>(cueSql, [
          accessible.id,
          orQuery,
          limit + 1,
          offset,
        ]);
      }
    }

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return {
      hasTimestamps: true,
      items,
      hasMore,
      nextOffset: hasMore ? offset + items.length : null,
    };
  }

  // Plain-text fallback: bounded local matching with zero AI egress.
  const sentences = transcript.fullText
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const matching = sentences.filter((s) => {
    const lower = s.toLowerCase();
    return tokens.every((tok) => lower.includes(tok));
  });
  const paged = matching.slice(offset, offset + limit + 1);
  const hasMore = paged.length > limit;
  const items: InVideoTranscriptSearchHit[] = (hasMore ? paged.slice(0, limit) : paged).map(
    (line) => ({
      cueIndex: null,
      startMs: null,
      endMs: null,
      snippet: line.slice(0, 300),
    })
  );

  return {
    hasTimestamps: false,
    items,
    hasMore,
    nextOffset: hasMore ? offset + items.length : null,
  };
}

/**
 * Privacy-safe AI intelligence query for Stage 2B APIs.
 * Never exposes consentActive, stale/revoked artifacts, or job queue state to non-owners.
 */
export async function getVideoIntelligenceForApi(
  videoPublicId: string,
  viewer: User | null
): Promise<VideoIntelligenceApiResponse> {
  const { drizzle: db } = await resolveDbHandle();
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  let accessible: Video;
  try {
    accessible = assertReadableVideo(video, viewer);
  } catch (err) {
    if (err instanceof TranscriptDbError) {
      throw new AiDbError(err.code, err.message);
    }
    throw err;
  }

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, accessible.id))
    .limit(1);

  const consentActive = Boolean(
    transcript &&
      transcript.allowExternalAi &&
      transcript.externalAiConsentAt &&
      transcript.externalAiConsentPurpose === AI_CONSENT_PURPOSE &&
      transcript.externalAiDisclosureVersion === AI_DISCLOSURE_VERSION
  );

  const rows: VideoAiArtifact[] = await db
    .select()
    .from(videoAiArtifacts)
    .where(eq(videoAiArtifacts.videoId, accessible.id))
    .orderBy(asc(videoAiArtifacts.artifactType));

  const isOwner = Boolean(viewer && viewer.id === accessible.userId);
  const artifacts: PublicSafeArtifactView[] = [];

  for (const row of rows) {
    const isStale =
      !transcript ||
      row.transcriptId !== transcript.id ||
      row.transcriptVersion !== transcript.version ||
      row.transcriptContentHash !== transcript.contentHash;
    const publiclyVisible = !isStale && consentActive && accessible.status === "ready";

    if (!isOwner && !publiclyVisible) {
      continue;
    }

    artifacts.push({
      publicId: row.publicId,
      artifactType: row.artifactType,
      status: row.status,
      provider: row.provider ?? null,
      model: row.model ?? null,
      transcriptVersion: row.transcriptVersion,
      transcriptContentHash: row.transcriptContentHash,
      payload: parseStoredPayload(row.payloadJson),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ...(isOwner ? { isStale, publiclyVisible } : {}),
    });
  }

  let jobs: SafeOwnerJobView[] = [];
  if (isOwner) {
    const jobRows = await db
      .select()
      .from(videoAiJobs)
      .where(eq(videoAiJobs.videoId, accessible.id))
      .orderBy(desc(videoAiJobs.createdAt), desc(videoAiJobs.id))
      .limit(15);

    jobs = jobRows.map((j) => ({
      publicId: j.publicId,
      artifactType: j.artifactType,
      status: j.status,
      provider: j.provider ?? null,
      model: j.model ?? null,
      transcriptVersion: j.transcriptVersion,
      errorCode: j.errorCode ?? null,
      errorMessage: j.errorMessage ?? null,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
      completedAt: j.completedAt ?? null,
    }));
  }

  const aiConfigured = getAIStatus().configured;
  const askAiEnabled = Boolean(
    accessible.status === "ready" && transcript && consentActive && aiConfigured
  );

  return {
    videoPublicId: accessible.publicId,
    isOwner,
    aiConfigured,
    askAiEnabled,
    hasTranscript: Boolean(transcript),
    hasTimestamps: Boolean(transcript?.hasTimestamps),
    currentTranscriptVersion: transcript?.version ?? null,
    ...(isOwner ? { consentActive } : {}),
    artifacts,
    jobs,
  };
}

/**
 * Enqueues missing, stale, or explicitly regenerated AI artifact jobs for a creator video.
 * Preserves existing valid artifacts until replacements succeed cleanly.
 */
export async function enqueueBatchAiArtifactJobs(
  actor: User,
  input: {
    videoPublicId: string;
    preferredProvider?: AIProviderId;
    forceRegenerate?: boolean;
    onAnyQueued?: (queuedJobs: SafeOwnerJobView[]) => void;
  }
): Promise<BatchEnqueueResult> {
  const { drizzle: db } = await resolveDbHandle();
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicId, input.videoPublicId))
    .limit(1);

  if (!video) {
    throw new AiDbError("NOT_FOUND", "Video not found.");
  }
  if (video.userId !== actor.id) {
    throw new AiDbError("FORBIDDEN", "Only the video creator can generate AI artifacts.");
  }
  if (video.status === "blocked") {
    throw new AiDbError("FORBIDDEN", "Blocked videos cannot be processed by AI.");
  }
  if (video.status !== "ready") {
    throw new AiDbError("BAD_REQUEST", "Video must finish processing before AI generation.");
  }

  const [transcript] = await db
    .select()
    .from(videoTranscripts)
    .where(eq(videoTranscripts.videoId, video.id))
    .limit(1);

  if (!transcript) {
    throw new AiDbError(
      "BAD_REQUEST",
      "Upload or paste a transcript before generating AI artifacts."
    );
  }

  const consentCheck = evaluateConsentStatus(video, transcript);
  if (!consentCheck.ok) {
    throw new AiDbError("FORBIDDEN", consentCheck.message);
  }

  const existingArtifacts = await db
    .select()
    .from(videoAiArtifacts)
    .where(eq(videoAiArtifacts.videoId, video.id));

  const freshSet = new Set<AiArtifactType>();
  if (!input.forceRegenerate) {
    for (const art of existingArtifacts) {
      if (
        art.transcriptId === transcript.id &&
        art.transcriptVersion === transcript.version &&
        art.transcriptContentHash === transcript.contentHash
      ) {
        freshSet.add(art.artifactType);
      }
    }
  }

  const queued: SafeOwnerJobView[] = [];
  const skipped: Array<{ artifactType: AiArtifactType; reason: BatchArtifactSkipReason }> = [];
  const providerAvailable = resolveAIProvider(input.preferredProvider) !== null;

  const anyNeedsExternalProvider = AI_ARTIFACT_TYPES.some(
    (artifactType) =>
      !freshSet.has(artifactType) && !(artifactType === "chapters" && !transcript.hasTimestamps)
  );
  if (anyNeedsExternalProvider && !providerAvailable) {
    throw new AiDbError(
      "BAD_REQUEST",
      input.preferredProvider
        ? `Requested AI provider (${input.preferredProvider}) is not configured.`
        : "No external AI provider is configured."
    );
  }

  try {
    for (const artifactType of AI_ARTIFACT_TYPES) {
      if (freshSet.has(artifactType)) {
        skipped.push({ artifactType, reason: "already_fresh" });
        continue;
      }

      try {
        const job = await enqueueAiArtifactJob(actor, {
          videoPublicId: input.videoPublicId,
          artifactType,
          preferredProvider: input.preferredProvider,
        });
        queued.push({
          publicId: job.publicId,
          artifactType: job.artifactType,
          status: job.status,
          provider: job.provider ?? null,
          model: job.model ?? null,
          transcriptVersion: job.transcriptVersion,
          errorCode: job.errorCode ?? null,
          errorMessage: job.errorMessage ?? null,
          createdAt: job.createdAt,
          updatedAt: job.updatedAt,
          completedAt: job.completedAt ?? null,
        });
      } catch (err) {
        if (err instanceof AiDbError && err.code === "CONFLICT") {
          skipped.push({ artifactType, reason: "already_queued" });
          continue;
        }
        throw err;
      }
    }
  } finally {
    if (queued.length > 0) {
      input.onAnyQueued?.(queued);
    }
  }

  return { queued, skipped };
}
