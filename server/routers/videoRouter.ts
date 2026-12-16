import { TRPCError } from "@trpc/server";
import fs from "node:fs";
import { z } from "zod";
import { checkRateLimit, getClientKey } from "../_core/rateLimit";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import * as db from "../db";
import {
  deleteMediaFile,
  MediaValidationError,
  resolveSafeStoragePath,
  validateMediaFileHeader,
} from "../mediaStorage";

const visibilitySchema = z.enum(["public", "unlisted", "private"]);

const createVideoSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(120, "Title cannot exceed 120 characters"),
  description: z.string().trim().max(5000, "Description is too long").optional().nullable(),
  categoryId: z.number().int().positive().optional().nullable(),
  visibility: visibilitySchema.default("public"),
  durationSeconds: z.number().int().min(0).max(60 * 60 * 12).default(0),
  videoStorageKey: z.string().trim().min(1),
  thumbnailStorageKey: z.string().trim().optional().nullable(),
});

const updateVideoSchema = z.object({
  publicId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(5000).optional().nullable(),
  categoryId: z.number().int().positive().optional().nullable(),
  visibility: visibilitySchema.optional(),
  thumbnailStorageKey: z.string().trim().optional().nullable(),
});

function mapMediaMutationError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof MediaValidationError) {
    throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
  }
  if (error instanceof Error) {
    switch (error.message) {
      case "VIDEO_NOT_FOUND":
        throw new TRPCError({ code: "NOT_FOUND", message: "Video not found." });
      case "VIDEO_FORBIDDEN":
      case "UPLOAD_FORBIDDEN":
      case "THUMB_FORBIDDEN":
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You do not have permission to use or modify this media resource.",
        });
      case "VIDEO_BLOCKED":
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This video is blocked by moderation and cannot be edited.",
        });
      case "UPLOAD_NOT_FOUND":
      case "THUMB_NOT_FOUND":
      case "UPLOAD_INVALID_BUCKET":
      case "THUMB_INVALID_BUCKET":
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Uploaded media record was not found or has an invalid bucket.",
        });
      case "UPLOAD_ALREADY_CLAIMED":
      case "THUMB_ALREADY_CLAIMED":
        throw new TRPCError({
          code: "CONFLICT",
          message: "This uploaded media file has already been claimed.",
        });
    }
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Video operation failed." });
}

export const videoRouter = router({
  listFeed: publicProcedure
    .input(
      z
        .object({
          categorySlug: z.string().trim().max(64).optional(),
          search: z.string().trim().max(120).optional(),
          sort: z.enum(["recent", "trending", "views"]).default("recent"),
          excludePublicId: z.string().trim().max(32).optional(),
          limit: z.number().int().min(1).max(50).default(24),
          offset: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ input }) => {
      return db.listPublicVideos(input ?? {});
    }),

  getById: publicProcedure
    .input(z.object({ publicId: z.string().trim().min(1).max(32) }))
    .query(async ({ input, ctx }) => {
      const video = await db.getVideoDetailsByPublicId(input.publicId);
      if (!video) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Video not found." });
      }

      if (video.status === "blocked") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This video is unavailable due to moderation.",
        });
      }

      const isOwner = Boolean(ctx.user && (ctx.user.id === video.userId || ctx.user.role === "admin"));
      if (video.visibility === "private" && !isOwner) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This video is private.",
        });
      }

      if (video.status !== "ready" && !isOwner) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This video is unavailable.",
        });
      }

      return {
        ...video,
        isOwner,
      };
    }),

  incrementView: publicProcedure
    .input(z.object({ publicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      const video = await db.getVideoRecordByPublicId(input.publicId);
      if (!video) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Video not found." });
      }
      if (video.status === "blocked") {
        throw new TRPCError({ code: "FORBIDDEN", message: "This video is unavailable." });
      }
      const isOwner = Boolean(ctx.user && (ctx.user.id === video.userId || ctx.user.role === "admin"));
      if ((video.visibility === "private" || video.status !== "ready") && !isOwner) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Cannot access this video." });
      }

      const throttle = checkRateLimit(`${getClientKey(ctx.req)}:${input.publicId}`, {
        keyPrefix: "video-view",
        maxRequests: 1,
        windowMs: 60_000,
      });
      if (!throttle.allowed) {
        return { viewsCount: video.viewsCount, counted: false };
      }

      const viewsCount = await db.incrementVideoViews(input.publicId);
      return { viewsCount, counted: true };
    }),

  listMine: protectedProcedure.query(async ({ ctx }) => {
    return db.listUserVideos(ctx.user.id);
  }),

  create: protectedProcedure.input(createVideoSchema).mutation(async ({ ctx, input }) => {
    try {
      const videoPath = resolveSafeStoragePath(input.videoStorageKey);
      if (!input.videoStorageKey.startsWith("videos/") || !fs.existsSync(videoPath)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Uploaded video file was not found in media storage.",
        });
      }

      // Derive authoritative MIME & file size from disk inspection (never trust client metadata).
      const inspectedVideo = await validateMediaFileHeader(videoPath, "video", undefined);
      const videoStat = await fs.promises.stat(videoPath);

      if (input.thumbnailStorageKey) {
        const thumbPath = resolveSafeStoragePath(input.thumbnailStorageKey);
        if (!input.thumbnailStorageKey.startsWith("thumbnails/") || !fs.existsSync(thumbPath)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Uploaded thumbnail file was not found in media storage.",
          });
        }
        await validateMediaFileHeader(thumbPath, "image", undefined);
      }

      if (input.categoryId !== null && input.categoryId !== undefined) {
        const cat = await db.getCategoryById(input.categoryId);
        if (!cat) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Selected category does not exist." });
        }
      }

      return await db.createVideoWithClaimedUploads({
        user: ctx.user,
        categoryId: input.categoryId ?? null,
        title: input.title,
        description: input.description,
        visibility: input.visibility,
        durationSeconds: input.durationSeconds,
        videoStorageKey: input.videoStorageKey,
        thumbnailStorageKey: input.thumbnailStorageKey ?? null,
        verifiedMimeType: inspectedVideo.mimeType,
        verifiedFileSizeBytes: videoStat.size,
      });
    } catch (error) {
      mapMediaMutationError(error);
    }
  }),

  update: protectedProcedure.input(updateVideoSchema).mutation(async ({ ctx, input }) => {
    try {
      if (input.categoryId !== null && input.categoryId !== undefined) {
        const cat = await db.getCategoryById(input.categoryId);
        if (!cat) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Selected category does not exist." });
        }
      }

      if (input.thumbnailStorageKey) {
        const thumbPath = resolveSafeStoragePath(input.thumbnailStorageKey);
        if (!input.thumbnailStorageKey.startsWith("thumbnails/") || !fs.existsSync(thumbPath)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Uploaded thumbnail file was not found.",
          });
        }
        await validateMediaFileHeader(thumbPath, "image", undefined);
      }

      const { updated, replacedThumbnailKey } = await db.updateVideoWithClaimedThumbnail(
        input.publicId,
        ctx.user.id,
        ctx.user.role === "admin",
        {
          title: input.title,
          description: input.description,
          categoryId: input.categoryId,
          visibility: input.visibility,
          thumbnailStorageKey: input.thumbnailStorageKey,
        }
      );

      if (replacedThumbnailKey) {
        await deleteMediaFile(replacedThumbnailKey);
      }

      return updated;
    } catch (error) {
      mapMediaMutationError(error);
    }
  }),

  delete: protectedProcedure
    .input(z.object({ publicId: z.string().trim().min(1) }))
    .mutation(async ({ ctx, input }) => {
      try {
        const { deleted, keysToDelete } = await db.deleteVideoAndCollectMedia(
          input.publicId,
          ctx.user.id,
          ctx.user.role === "admin"
        );

        for (const key of keysToDelete) {
          await deleteMediaFile(key);
        }

        return { success: true, publicId: deleted?.publicId ?? input.publicId };
      } catch (error) {
        mapMediaMutationError(error);
      }
    }),
});
