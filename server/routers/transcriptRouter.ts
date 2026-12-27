import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { checkRateLimitDistributed, getClientKey } from "../_core/rateLimit";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import {
  deleteVideoTranscript,
  getVideoTranscriptForViewer,
  TranscriptDbError,
  updateTranscriptExternalAiConsent,
  upsertCreatorTranscript,
} from "../transcriptDb";
import { MAX_TRANSCRIPT_BYTES } from "../transcriptParser";

const publicIdSchema = z.string().trim().min(1).max(32);

const saveTranscriptSchema = z.object({
  publicId: publicIdSchema,
  format: z.enum(["vtt", "srt", "text"]),
  content: z
    .string()
    .min(1, "Transcript content is required.")
    .max(MAX_TRANSCRIPT_BYTES, "Transcript content exceeds the 512 KB limit."),
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/, "Invalid language tag.")
    .default("en"),
  allowExternalAi: z.boolean().optional(),
});

function mapTranscriptError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof TranscriptDbError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Transcript operation failed.",
  });
}

async function enforceWriteRateLimit(
  userId: number,
  clientIp: string
): Promise<void> {
  const userRate = await checkRateLimitDistributed(`user:${userId}`, {
    keyPrefix: "transcript-write-user",
    maxRequests: 30,
    windowMs: 15 * 60 * 1000,
  });
  const ipRate = await checkRateLimitDistributed(clientIp, {
    keyPrefix: "transcript-write-ip",
    maxRequests: 60,
    windowMs: 15 * 60 * 1000,
  });
  if (!userRate.allowed || !ipRate.allowed) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Too many transcript updates. Please wait a few minutes before trying again.",
    });
  }
}

export const transcriptRouter = router({
  get: publicProcedure
    .input(z.object({ publicId: publicIdSchema }))
    .query(async ({ input, ctx }) => {
      try {
        return await getVideoTranscriptForViewer(input.publicId, ctx.user);
      } catch (error) {
        mapTranscriptError(error);
      }
    }),

  save: protectedProcedure.input(saveTranscriptSchema).mutation(async ({ input, ctx }) => {
    await enforceWriteRateLimit(ctx.user.id, ctx.platform?.clientIp ?? getClientKey(ctx.req));
    try {
      return await upsertCreatorTranscript(ctx.user, input);
    } catch (error) {
      mapTranscriptError(error);
    }
  }),

  updateConsent: protectedProcedure
    .input(
      z.object({
        publicId: publicIdSchema,
        allowExternalAi: z.boolean(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await enforceWriteRateLimit(ctx.user.id, ctx.platform?.clientIp ?? getClientKey(ctx.req));
      try {
        return await updateTranscriptExternalAiConsent(
          ctx.user,
          input.publicId,
          input.allowExternalAi
        );
      } catch (error) {
        mapTranscriptError(error);
      }
    }),

  delete: protectedProcedure
    .input(z.object({ publicId: publicIdSchema }))
    .mutation(async ({ input, ctx }) => {
      await enforceWriteRateLimit(ctx.user.id, ctx.platform?.clientIp ?? getClientKey(ctx.req));
      try {
        return await deleteVideoTranscript(ctx.user, input.publicId);
      } catch (error) {
        mapTranscriptError(error);
      }
    }),
});
