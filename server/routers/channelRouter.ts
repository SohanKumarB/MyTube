import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { normalizeHandle } from "../_core/localAuth";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import * as db from "../db";
import * as socialDb from "../socialDb";

const SAFE_ASSET_URL_REGEX =
  /^\/api\/media\/asset\/(avatars|banners)\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/;

const createChannelSchema = z.object({
  handle: z
    .string()
    .trim()
    .min(3, "Handle must be at least 3 characters")
    .max(30, "Handle cannot exceed 30 characters"),
  displayName: z
    .string()
    .trim()
    .min(2, "Channel name must be at least 2 characters")
    .max(60, "Channel name cannot exceed 60 characters"),
  bio: z.string().trim().max(500, "Bio cannot exceed 500 characters").optional().nullable(),
});

const updateChannelSchema = z.object({
  handle: z.string().trim().min(3).max(30).optional(),
  displayName: z.string().trim().min(2).max(60).optional(),
  bio: z.string().trim().max(500).optional().nullable(),
  avatarUrl: z
    .string()
    .trim()
    .refine(
      (val) => val === "" || SAFE_ASSET_URL_REGEX.test(val),
      "Invalid avatar asset path"
    )
    .optional()
    .nullable(),
  bannerUrl: z
    .string()
    .trim()
    .refine(
      (val) => val === "" || SAFE_ASSET_URL_REGEX.test(val),
      "Invalid banner asset path"
    )
    .optional()
    .nullable(),
});

export const channelRouter = router({
  mine: protectedProcedure.query(async ({ ctx }) => {
    return db.getChannelByUserId(ctx.user.id);
  }),

  create: protectedProcedure.input(createChannelSchema).mutation(async ({ ctx, input }) => {
    try {
      return await db.createChannelForUser(ctx.user.id, input);
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === "CHANNEL_EXISTS") {
          throw new TRPCError({ code: "CONFLICT", message: "You already have a channel." });
        }
        if (error.message === "HANDLE_TAKEN") {
          throw new TRPCError({ code: "CONFLICT", message: "That handle is already taken." });
        }
        if (error.message === "INVALID_HANDLE") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Handle must contain at least 3 alphanumeric characters.",
          });
        }
        if (error.message === "INVALID_ASSET") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Invalid avatar or banner asset path.",
          });
        }
        if (error.message === "ASSET_FORBIDDEN") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You do not have permission to use that uploaded asset.",
          });
        }
        if (error.message === "ASSET_ALREADY_CLAIMED") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This uploaded asset is already claimed.",
          });
        }
      }
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Unable to create channel." });
    }
  }),

  update: protectedProcedure.input(updateChannelSchema).mutation(async ({ ctx, input }) => {
    try {
      return await db.updateChannelForUser(ctx.user.id, input);
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === "CHANNEL_NOT_FOUND") {
          throw new TRPCError({ code: "NOT_FOUND", message: "Channel not found." });
        }
        if (error.message === "HANDLE_TAKEN") {
          throw new TRPCError({ code: "CONFLICT", message: "That handle is already taken." });
        }
        if (error.message === "INVALID_HANDLE") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Handle must contain at least 3 alphanumeric characters.",
          });
        }
        if (error.message === "INVALID_ASSET") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Invalid avatar or banner asset path.",
          });
        }
        if (error.message === "ASSET_FORBIDDEN") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You do not have permission to use that uploaded asset.",
          });
        }
        if (error.message === "ASSET_ALREADY_CLAIMED") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "This uploaded asset is already claimed.",
          });
        }
      }
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Unable to update channel." });
    }
  }),

  byHandle: publicProcedure
    .input(z.object({ handle: z.string().trim().min(1).max(60) }))
    .query(async ({ input, ctx }) => {
      const normalized = normalizeHandle(input.handle);
      const channel = await db.getChannelByHandle(normalized);
      if (!channel) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Channel not found." });
      }

      const isOwner = ctx.user?.id === channel.userId;
      const [videos, subState] = await Promise.all([
        isOwner
          ? db.listUserVideos(channel.userId)
          : db.listPublicVideos({ channelUserId: channel.userId, limit: 50 }),
        socialDb.getChannelSubscriptionState(channel.handle, ctx.user),
      ]);

      return {
        channel,
        isOwner,
        videos,
        subscriberCount: subState.subscriberCount,
        isSubscribed: subState.isSubscribed,
      };
    }),
});
