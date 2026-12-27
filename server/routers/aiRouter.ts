import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { checkRateLimitDistributed, getClientKey } from "../_core/rateLimit";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import {
  AiDbError,
  deleteVideoAiArtifacts,
  enqueueAiArtifactJob,
  enqueueBatchAiArtifactJobs,
  getVideoIntelligenceForApi,
  searchOwnerTranscriptsFts,
  searchPublicTranscriptsPaginated,
  searchSingleVideoTranscriptCues,
} from "../aiDb";
import { dispatchEnqueuedAiJobs } from "../aiQueueDispatcher";
import { askAiHistorySchema } from "../aiArtifactSchemas";
import { AskAiProviderError, askVideoWithAi } from "../askAiService";
import { TranscriptDbError } from "../transcriptDb";

const publicIdSchema = z.string().trim().min(1).max(32);
const artifactTypeSchema = z.enum(["summary", "chapters", "learning_notes"]);
const preferredProviderSchema = z.enum(["openai", "gemini", "manus"]).optional();
const searchQuerySchema = z.string().trim().min(1, "Search query is required.").max(120);

function mapAiError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof AiDbError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  if (error instanceof TranscriptDbError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  if (error instanceof AskAiProviderError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "AI operation failed.",
  });
}

async function enforceIpLimit(
  clientKey: string,
  keyPrefix: string,
  maxRequests: number,
  windowMs: number,
  message: string
): Promise<void> {
  const ipRate = await checkRateLimitDistributed(clientKey, {
    keyPrefix,
    maxRequests,
    windowMs,
  });
  if (!ipRate.allowed) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message });
  }
}

export const aiRouter = router({
  getVideoIntelligence: publicProcedure
    .input(z.object({ publicId: publicIdSchema }))
    .query(async ({ input, ctx }) => {
      try {
        return await getVideoIntelligenceForApi(input.publicId, ctx.user);
      } catch (error) {
        mapAiError(error);
      }
    }),

  generateArtifact: protectedProcedure
    .input(
      z.object({
        publicId: publicIdSchema,
        artifactType: artifactTypeSchema,
        preferredProvider: preferredProviderSchema,
      })
    )
    .mutation(async ({ input, ctx }) => {
      await enforceIpLimit(
        ctx.platform?.clientIp ?? getClientKey(ctx.req),
        "ai-generate-ip",
        30,
        60 * 60 * 1000,
        "Too many AI generation requests from this network. Please try again later."
      );

      try {
        const job = await enqueueAiArtifactJob(ctx.user, {
          videoPublicId: input.publicId,
          artifactType: input.artifactType,
          preferredProvider: input.preferredProvider,
          requireConfiguredProvider: true,
        });

        await dispatchEnqueuedAiJobs([
          {
            jobPublicId: job.publicId,
            videoPublicId: input.publicId,
            artifactType: job.artifactType,
          },
        ]);

        return {
          job: {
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
          },
        };
      } catch (error) {
        mapAiError(error);
      }
    }),

  generateAllArtifacts: protectedProcedure
    .input(
      z.object({
        publicId: publicIdSchema,
        preferredProvider: preferredProviderSchema,
        forceRegenerate: z.boolean().default(false),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await enforceIpLimit(
        ctx.platform?.clientIp ?? getClientKey(ctx.req),
        "ai-generate-ip",
        30,
        60 * 60 * 1000,
        "Too many AI generation requests from this network. Please try again later."
      );

      let jobsToDispatch: Array<{
        jobPublicId: string;
        videoPublicId: string;
        artifactType: "summary" | "chapters" | "learning_notes";
      }> = [];
      try {
        const result = await enqueueBatchAiArtifactJobs(ctx.user, {
          videoPublicId: input.publicId,
          preferredProvider: input.preferredProvider,
          forceRegenerate: input.forceRegenerate,
          onAnyQueued: (queuedJobs) => {
            jobsToDispatch = queuedJobs.map((job) => ({
              jobPublicId: job.publicId,
              videoPublicId: input.publicId,
              artifactType: job.artifactType,
            }));
          },
        });

        return result;
      } catch (error) {
        mapAiError(error);
      } finally {
        if (jobsToDispatch.length > 0) {
          await dispatchEnqueuedAiJobs(jobsToDispatch).catch(() => {});
        }
      }
    }),

  deleteArtifact: protectedProcedure
    .input(
      z.object({
        publicId: publicIdSchema,
        artifactType: artifactTypeSchema.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "ai-delete-user",
        maxRequests: 30,
        windowMs: 15 * 60 * 1000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many artifact deletion requests. Please wait a few minutes.",
        });
      }

      try {
        return await deleteVideoAiArtifacts(ctx.user, input.publicId, input.artifactType);
      } catch (error) {
        mapAiError(error);
      }
    }),

  searchTranscripts: publicProcedure
    .input(
      z.object({
        query: searchQuerySchema,
        limit: z.number().int().min(1).max(30).default(15),
        offset: z.number().int().min(0).max(500).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      await enforceIpLimit(
        ctx.platform?.clientIp ?? getClientKey(ctx.req),
        "ai-search-public-ip",
        60,
        60 * 1000,
        "Too many search requests. Please wait a minute before searching again."
      );

      try {
        return await searchPublicTranscriptsPaginated(input.query, {
          limit: input.limit,
          offset: input.offset,
        });
      } catch (error) {
        mapAiError(error);
      }
    }),

  searchVideoTranscript: publicProcedure
    .input(
      z.object({
        publicId: publicIdSchema,
        query: searchQuerySchema,
        limit: z.number().int().min(1).max(30).default(20),
        offset: z.number().int().min(0).max(200).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      await enforceIpLimit(
        ctx.platform?.clientIp ?? getClientKey(ctx.req),
        "ai-search-video-ip",
        60,
        60 * 1000,
        "Too many transcript search requests. Please wait a minute."
      );

      try {
        return await searchSingleVideoTranscriptCues(input.publicId, input.query, ctx.user, {
          limit: input.limit,
          offset: input.offset,
        });
      } catch (error) {
        mapAiError(error);
      }
    }),

  searchMyTranscripts: protectedProcedure
    .input(
      z.object({
        query: searchQuerySchema,
        limit: z.number().int().min(1).max(30).default(15),
        offset: z.number().int().min(0).max(500).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "ai-search-owner-user",
        maxRequests: 60,
        windowMs: 60 * 1000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many Studio transcript search requests. Please wait a minute.",
        });
      }

      try {
        return await searchOwnerTranscriptsFts(ctx.user, input.query, {
          limit: input.limit,
          offset: input.offset,
        });
      } catch (error) {
        mapAiError(error);
      }
    }),

  askVideo: protectedProcedure
    .input(
      z.object({
        publicId: publicIdSchema,
        question: z
          .string()
          .trim()
          .min(2, "Question must be at least 2 characters.")
          .max(500, "Question cannot exceed 500 characters."),
        history: askAiHistorySchema.optional(),
        expectedTranscriptVersion: z.number().int().positive().optional(),
        preferredProvider: preferredProviderSchema,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const user15m = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "ai-ask-user-15m",
        maxRequests: 15,
        windowMs: 15 * 60 * 1000,
      });
      const user24h = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "ai-ask-user-24h",
        maxRequests: 60,
        windowMs: 24 * 60 * 60 * 1000,
      });
      const ip15m = await checkRateLimitDistributed(ctx.platform?.clientIp ?? getClientKey(ctx.req), {
        keyPrefix: "ai-ask-ip-15m",
        maxRequests: 30,
        windowMs: 15 * 60 * 1000,
      });

      if (!user15m.allowed || !user24h.allowed || !ip15m.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Ask AI rate limit reached. Please wait before asking another question.",
        });
      }

      try {
        return await askVideoWithAi(ctx.user, {
          videoPublicId: input.publicId,
          question: input.question,
          history: input.history,
          expectedTranscriptVersion: input.expectedTranscriptVersion,
          preferredProvider: input.preferredProvider,
        });
      } catch (error) {
        mapAiError(error);
      }
    }),
});
