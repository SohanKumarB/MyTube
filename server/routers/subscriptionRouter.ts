import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import * as socialDb from "../socialDb";

function mapSocialError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof socialDb.SocialError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Subscription operation failed." });
}

export const subscriptionRouter = router({
  getState: publicProcedure
    .input(z.object({ channelHandle: z.string().trim().min(1).max(60) }))
    .query(async ({ input, ctx }) => {
      try {
        return await socialDb.getChannelSubscriptionState(input.channelHandle, ctx.user);
      } catch (error) {
        mapSocialError(error);
      }
    }),

  subscribe: protectedProcedure
    .input(z.object({ channelHandle: z.string().trim().min(1).max(60) }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await socialDb.subscribeToChannel(ctx.user, input.channelHandle);
      } catch (error) {
        mapSocialError(error);
      }
    }),

  unsubscribe: protectedProcedure
    .input(z.object({ channelHandle: z.string().trim().min(1).max(60) }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await socialDb.unsubscribeFromChannel(ctx.user, input.channelHandle);
      } catch (error) {
        mapSocialError(error);
      }
    }),

  listSubscribers: protectedProcedure
    .input(
      z.object({
        channelHandle: z.string().trim().min(1).max(60),
        limit: z.number().int().min(1).max(50).default(20),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      try {
        return await socialDb.listChannelSubscribers(input.channelHandle, ctx.user, {
          limit: input.limit,
          offset: input.offset,
        });
      } catch (error) {
        mapSocialError(error);
      }
    }),

  listChannels: protectedProcedure.query(async ({ ctx }) => {
    return socialDb.listUserSubscribedChannels(ctx.user.id);
  }),

  feed: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(50).default(12),
          offset: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      return socialDb.listSubscribedFeed(ctx.user.id, input ?? {});
    }),
});
