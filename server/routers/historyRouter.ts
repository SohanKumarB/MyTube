import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as activityDb from "../activityDb";
import { checkRateLimitDistributed } from "../_core/rateLimit";
import { protectedProcedure, router } from "../_core/trpc";
import { SocialError } from "../socialDb";

function mapHistoryError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof SocialError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Watch history operation failed." });
}

export const historyRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          search: z.string().trim().max(120).optional(),
          limit: z.number().int().min(1).max(50).default(15),
          offset: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      return activityDb.listWatchHistory(ctx.user, input ?? {});
    }),

  recordView: protectedProcedure
    .input(
      z.object({
        videoPublicId: z.string().trim().min(1).max(32),
        progressSeconds: z.number().min(0).max(60 * 60 * 24).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "history-record",
        maxRequests: 120,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Watch history updates are temporarily rate-limited.",
        });
      }

      try {
        return await activityDb.recordWatchHistory(
          ctx.user,
          input.videoPublicId,
          input.progressSeconds
        );
      } catch (error) {
        mapHistoryError(error);
      }
    }),

  removeEntry: protectedProcedure
    .input(z.object({ videoPublicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await activityDb.removeWatchHistoryEntry(ctx.user.id, input.videoPublicId);
      } catch (error) {
        mapHistoryError(error);
      }
    }),

  clearAll: protectedProcedure.mutation(async ({ ctx }) => {
    try {
      return await activityDb.clearWatchHistory(ctx.user.id);
    } catch (error) {
      mapHistoryError(error);
    }
  }),
});
