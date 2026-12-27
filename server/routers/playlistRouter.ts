import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as activityDb from "../activityDb";
import { checkRateLimitDistributed } from "../_core/rateLimit";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { SocialError } from "../socialDb";

function mapActivityError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof SocialError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Playlist operation failed." });
}

const playlistTitleSchema = z
  .string()
  .trim()
  .min(1, "Playlist title is required.")
  .max(100, "Playlist title cannot exceed 100 characters.");

const playlistDescriptionSchema = z
  .string()
  .trim()
  .max(1000, "Description cannot exceed 1000 characters.")
  .optional()
  .nullable();

const playlistVisibilitySchema = z.enum(["public", "private"]);

export const playlistRouter = router({
  listMine: protectedProcedure.query(async ({ ctx }) => {
    return activityDb.listUserPlaylists(ctx.user.id);
  }),

  listByChannel: publicProcedure
    .input(z.object({ channelHandle: z.string().trim().min(1).max(64) }))
    .query(async ({ input }) => {
      return activityDb.listPublicChannelPlaylists(input.channelHandle);
    }),

  saveStateForVideo: protectedProcedure
    .input(z.object({ videoPublicId: z.string().trim().min(1).max(32) }))
    .query(async ({ input, ctx }) => {
      try {
        return await activityDb.getUserSaveStateForVideo(ctx.user, input.videoPublicId);
      } catch (error) {
        mapActivityError(error);
      }
    }),

  getById: publicProcedure
    .input(z.object({ playlistPublicId: z.string().trim().min(1).max(32) }))
    .query(async ({ input, ctx }) => {
      try {
        return await activityDb.getPlaylistDetail(input.playlistPublicId, ctx.user);
      } catch (error) {
        mapActivityError(error);
      }
    }),

  create: protectedProcedure
    .input(
      z.object({
        title: playlistTitleSchema,
        description: playlistDescriptionSchema,
        visibility: playlistVisibilitySchema.default("private"),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "playlist-write",
        maxRequests: 30,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many playlist changes. Please wait a moment.",
        });
      }

      try {
        return await activityDb.createPlaylist(ctx.user, {
          title: input.title,
          description: input.description,
          visibility: input.visibility,
        });
      } catch (error) {
        mapActivityError(error);
      }
    }),

  update: protectedProcedure
    .input(
      z.object({
        playlistPublicId: z.string().trim().min(1).max(32),
        title: playlistTitleSchema.optional(),
        description: playlistDescriptionSchema,
        visibility: playlistVisibilitySchema.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        return await activityDb.updatePlaylist(input.playlistPublicId, ctx.user, {
          title: input.title,
          description: input.description,
          visibility: input.visibility,
        });
      } catch (error) {
        mapActivityError(error);
      }
    }),

  delete: protectedProcedure
    .input(z.object({ playlistPublicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      try {
        return await activityDb.deletePlaylist(input.playlistPublicId, ctx.user);
      } catch (error) {
        mapActivityError(error);
      }
    }),

  addItem: protectedProcedure
    .input(
      z.object({
        playlistPublicId: z.string().trim().min(1).max(32),
        videoPublicId: z.string().trim().min(1).max(32),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "playlist-item-write",
        maxRequests: 60,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many playlist updates. Please wait a moment.",
        });
      }

      try {
        return await activityDb.addVideoToPlaylist(
          input.playlistPublicId,
          input.videoPublicId,
          ctx.user
        );
      } catch (error) {
        mapActivityError(error);
      }
    }),

  removeItem: protectedProcedure
    .input(
      z.object({
        playlistPublicId: z.string().trim().min(1).max(32),
        videoPublicId: z.string().trim().min(1).max(32),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        return await activityDb.removeVideoFromPlaylist(
          input.playlistPublicId,
          input.videoPublicId,
          ctx.user
        );
      } catch (error) {
        mapActivityError(error);
      }
    }),

  reorderItems: protectedProcedure
    .input(
      z.object({
        playlistPublicId: z.string().trim().min(1).max(32),
        orderedVideoPublicIds: z.array(z.string().trim().min(1).max(32)).max(500),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        return await activityDb.reorderPlaylistItems(
          input.playlistPublicId,
          input.orderedVideoPublicIds,
          ctx.user
        );
      } catch (error) {
        mapActivityError(error);
      }
    }),
});
