import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import * as socialDb from "../socialDb";

function mapSocialError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof socialDb.SocialError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Engagement operation failed." });
}

export const engagementRouter = router({
  getLikeState: publicProcedure
    .input(z.object({ publicId: z.string().trim().min(1).max(32) }))
    .query(async ({ input, ctx }) => {
      try {
        return await socialDb.getVideoLikeState(input.publicId, ctx.user);
      } catch (error) {
        mapSocialError(error);
      }
    }),

  likeVideo: protectedProcedure
    .input(z.object({ publicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await socialDb.setVideoLikeState(input.publicId, ctx.user, true);
      } catch (error) {
        mapSocialError(error);
      }
    }),

  unlikeVideo: protectedProcedure
    .input(z.object({ publicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await socialDb.setVideoLikeState(input.publicId, ctx.user, false);
      } catch (error) {
        mapSocialError(error);
      }
    }),
});
