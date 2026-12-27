import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as activityDb from "../activityDb";
import { checkRateLimitDistributed } from "../_core/rateLimit";
import { protectedProcedure, router } from "../_core/trpc";
import { SocialError } from "../socialDb";

function mapWatchLaterError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof SocialError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Watch Later operation failed." });
}

export const watchLaterRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(50).default(12),
          offset: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      return activityDb.listWatchLater(ctx.user, input ?? {});
    }),

  listVideoIds: protectedProcedure.query(async ({ ctx }) => {
    return activityDb.listWatchLaterVideoIds(ctx.user.id);
  }),

  save: protectedProcedure
    .input(z.object({ videoPublicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "watch-later-write",
        maxRequests: 60,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many Watch Later updates. Please wait a moment.",
        });
      }

      try {
        return await activityDb.saveToWatchLater(ctx.user, input.videoPublicId);
      } catch (error) {
        mapWatchLaterError(error);
      }
    }),

  remove: protectedProcedure
    .input(z.object({ videoPublicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await activityDb.removeFromWatchLater(ctx.user.id, input.videoPublicId);
      } catch (error) {
        mapWatchLaterError(error);
      }
    }),
});
