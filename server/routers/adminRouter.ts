import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { REPORT_CATEGORIES, REPORT_STATUSES } from "../../drizzle/schema";
import { checkRateLimitDistributed } from "../_core/rateLimit";
import { adminProcedure, router } from "../_core/trpc";
import {
  AdminError,
  blockVideo,
  getModerationOverview,
  getVideoModerationHistory,
  getVideoModerationTarget,
  MAX_MODERATION_REASON_LENGTH,
  MIN_MODERATION_REASON_LENGTH,
  restoreVideo,
  searchAdminReports,
  setVideoVisibility,
} from "../adminDb";

const reasonSchema = z
  .string()
  .trim()
  .min(
    MIN_MODERATION_REASON_LENGTH,
    `Moderation reason must be at least ${MIN_MODERATION_REASON_LENGTH} characters.`
  )
  .max(
    MAX_MODERATION_REASON_LENGTH,
    `Moderation reason cannot exceed ${MAX_MODERATION_REASON_LENGTH} characters.`
  );

const publicIdSchema = z.string().trim().min(1).max(32);

function mapAdminError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof AdminError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Moderation operation failed.",
  });
}

async function enforceAdminRateLimit(userId: number, kind: "read" | "write"): Promise<void> {
  const rate = await checkRateLimitDistributed(`user:${userId}`, {
    keyPrefix: kind === "read" ? "admin-moderation-read" : "admin-moderation-write",
    maxRequests: kind === "read" ? 120 : 60,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Too many moderation requests. Please wait a moment.",
    });
  }
}

export const adminRouter = router({
  getModerationOverview: adminProcedure.query(async ({ ctx }) => {
    await enforceAdminRateLimit(ctx.user.id, "read");
    try {
      return await getModerationOverview();
    } catch (error) {
      mapAdminError(error);
    }
  }),

  searchReports: adminProcedure
    .input(
      z
        .object({
          status: z.enum(REPORT_STATUSES).optional(),
          category: z.enum(REPORT_CATEGORIES).optional(),
          search: z.string().trim().max(120).optional(),
          limit: z.number().int().min(1).max(50).default(20),
          offset: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      await enforceAdminRateLimit(ctx.user.id, "read");
      try {
        return await searchAdminReports(input ?? {});
      } catch (error) {
        mapAdminError(error);
      }
    }),

  getVideoModerationTarget: adminProcedure
    .input(z.object({ videoPublicId: publicIdSchema }))
    .query(async ({ input, ctx }) => {
      await enforceAdminRateLimit(ctx.user.id, "read");
      try {
        return await getVideoModerationTarget(input.videoPublicId);
      } catch (error) {
        mapAdminError(error);
      }
    }),

  getVideoModerationHistory: adminProcedure
    .input(z.object({ videoPublicId: publicIdSchema }))
    .query(async ({ input, ctx }) => {
      await enforceAdminRateLimit(ctx.user.id, "read");
      try {
        return await getVideoModerationHistory(input.videoPublicId);
      } catch (error) {
        mapAdminError(error);
      }
    }),

  blockVideo: adminProcedure
    .input(
      z.object({
        videoPublicId: publicIdSchema,
        reason: reasonSchema,
        linkedReportPublicId: publicIdSchema.optional().nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await enforceAdminRateLimit(ctx.user.id, "write");
      try {
        return await blockVideo(input.videoPublicId, ctx.user.id, {
          reason: input.reason,
          linkedReportPublicId: input.linkedReportPublicId ?? null,
        });
      } catch (error) {
        mapAdminError(error);
      }
    }),

  restoreVideo: adminProcedure
    .input(
      z.object({
        videoPublicId: publicIdSchema,
        reason: reasonSchema,
        linkedReportPublicId: publicIdSchema.optional().nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await enforceAdminRateLimit(ctx.user.id, "write");
      try {
        return await restoreVideo(input.videoPublicId, ctx.user.id, {
          reason: input.reason,
          linkedReportPublicId: input.linkedReportPublicId ?? null,
        });
      } catch (error) {
        mapAdminError(error);
      }
    }),

  setVideoVisibility: adminProcedure
    .input(
      z.object({
        videoPublicId: publicIdSchema,
        visibility: z.enum(["public", "unlisted", "private"]),
        reason: reasonSchema,
        linkedReportPublicId: publicIdSchema.optional().nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await enforceAdminRateLimit(ctx.user.id, "write");
      try {
        return await setVideoVisibility(input.videoPublicId, ctx.user.id, {
          visibility: input.visibility,
          reason: input.reason,
          linkedReportPublicId: input.linkedReportPublicId ?? null,
        });
      } catch (error) {
        mapAdminError(error);
      }
    }),
});
