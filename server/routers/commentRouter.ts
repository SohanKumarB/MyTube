import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { checkRateLimitDistributed } from "../_core/rateLimit";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import * as socialDb from "../socialDb";

const commentBodySchema = z
  .string()
  .trim()
  .min(1, "Comment cannot be empty.")
  .max(2000, "Comment cannot exceed 2000 characters.");

function mapSocialError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof socialDb.SocialError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Comment operation failed." });
}

export const commentRouter = router({
  list: publicProcedure
    .input(
      z.object({
        publicId: z.string().trim().min(1).max(32),
        limit: z.number().int().min(1).max(50).default(20),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      try {
        return await socialDb.listVideoComments(input.publicId, ctx.user, {
          limit: input.limit,
          offset: input.offset,
        });
      } catch (error) {
        mapSocialError(error);
      }
    }),

  create: protectedProcedure
    .input(
      z.object({
        publicId: z.string().trim().min(1).max(32),
        body: commentBodySchema,
        parentId: z.number().int().positive().optional().nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "comment-create",
        maxRequests: 30,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "You are commenting too quickly. Please wait a moment.",
        });
      }

      try {
        return await socialDb.createVideoComment(input.publicId, ctx.user, {
          body: input.body,
          parentId: input.parentId ?? null,
        });
      } catch (error) {
        mapSocialError(error);
      }
    }),

  update: protectedProcedure
    .input(
      z.object({
        commentId: z.number().int().positive(),
        body: commentBodySchema,
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        return await socialDb.updateVideoComment(input.commentId, ctx.user, input.body);
      } catch (error) {
        mapSocialError(error);
      }
    }),

  delete: protectedProcedure
    .input(z.object({ commentId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await socialDb.deleteVideoComment(input.commentId, ctx.user);
      } catch (error) {
        mapSocialError(error);
      }
    }),
});
