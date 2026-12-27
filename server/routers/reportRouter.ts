import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { checkRateLimitDistributed, getClientKey } from "../_core/rateLimit";
import { adminProcedure, protectedProcedure, router } from "../_core/trpc";
import {
  claimAdminReport,
  getAdminReportById,
  getMyVideoReportStatus,
  listAdminReports,
  listMyReports,
  MAX_REPORT_DESCRIPTION_LENGTH,
  MAX_RESOLUTION_NOTE_LENGTH,
  MIN_OTHER_DESCRIPTION_LENGTH,
  MIN_RESOLUTION_NOTE_LENGTH,
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  ReportError,
  submitVideoReport,
  updateAdminReportStatus,
} from "../reportDb";

const reportCategorySchema = z.enum(REPORT_CATEGORIES);
const reportStatusSchema = z.enum(REPORT_STATUSES);

const submitReportSchema = z
  .object({
    videoPublicId: z.string().trim().min(1, "Video ID is required.").max(32),
    category: reportCategorySchema,
    description: z
      .string()
      .trim()
      .max(
        MAX_REPORT_DESCRIPTION_LENGTH,
        `Description cannot exceed ${MAX_REPORT_DESCRIPTION_LENGTH} characters.`
      )
      .optional()
      .nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.category === "other") {
      const len = (val.description ?? "").trim().length;
      if (len < MIN_OTHER_DESCRIPTION_LENGTH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["description"],
          message: `Please provide at least ${MIN_OTHER_DESCRIPTION_LENGTH} characters when selecting 'Other'.`,
        });
      }
    }
  });

const updateStatusSchema = z
  .object({
    reportPublicId: z.string().trim().min(1).max(32),
    status: z.enum(["reviewing", "resolved", "dismissed"]),
    resolutionNote: z
      .string()
      .trim()
      .max(
        MAX_RESOLUTION_NOTE_LENGTH,
        `Resolution note cannot exceed ${MAX_RESOLUTION_NOTE_LENGTH} characters.`
      )
      .optional()
      .nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.status === "resolved" || val.status === "dismissed") {
      const len = (val.resolutionNote ?? "").trim().length;
      if (len < MIN_RESOLUTION_NOTE_LENGTH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["resolutionNote"],
          message: `Resolution note of at least ${MIN_RESOLUTION_NOTE_LENGTH} characters is required.`,
        });
      }
    }
  });

function mapReportError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof ReportError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Content reporting operation failed.",
  });
}

export const reportRouter = router({
  submit: protectedProcedure
    .input(submitReportSchema)
    .mutation(async ({ input, ctx }) => {
      const userKey = `user:${ctx.user.id}`;

      const user15m = await checkRateLimitDistributed(userKey, {
        keyPrefix: "report-submit-user-15m",
        maxRequests: 5,
        windowMs: 15 * 60_000,
      });
      if (!user15m.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "You have submitted too many reports recently. Please wait before trying again.",
        });
      }

      const user24h = await checkRateLimitDistributed(userKey, {
        keyPrefix: "report-submit-user-24h",
        maxRequests: 20,
        windowMs: 24 * 60 * 60_000,
      });
      if (!user24h.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Daily report submission limit reached. Please try again tomorrow.",
        });
      }

      const ipKey = ctx.platform?.clientIp ?? getClientKey(ctx.req);
      const ip15m = await checkRateLimitDistributed(ipKey, {
        keyPrefix: "report-submit-ip-15m",
        maxRequests: 10,
        windowMs: 15 * 60_000,
      });
      if (!ip15m.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many reports submitted from this network. Please try again later.",
        });
      }

      try {
        return await submitVideoReport(input.videoPublicId, ctx.user, {
          category: input.category,
          description: input.description ?? null,
        });
      } catch (error) {
        mapReportError(error);
      }
    }),

  getMyVideoStatus: protectedProcedure
    .input(z.object({ videoPublicId: z.string().trim().min(1).max(32) }))
    .query(async ({ input, ctx }) => {
      try {
        return await getMyVideoReportStatus(input.videoPublicId, ctx.user.id);
      } catch (error) {
        mapReportError(error);
      }
    }),

  listMine: protectedProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(50).default(20),
          offset: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      try {
        return await listMyReports(ctx.user.id, input ?? {});
      } catch (error) {
        mapReportError(error);
      }
    }),

  adminList: adminProcedure
    .input(
      z
        .object({
          status: reportStatusSchema.optional(),
          category: reportCategorySchema.optional(),
          limit: z.number().int().min(1).max(50).default(20),
          offset: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "admin-report-read",
        maxRequests: 120,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many moderation queue requests. Please wait a moment.",
        });
      }

      try {
        return await listAdminReports(input ?? {});
      } catch (error) {
        mapReportError(error);
      }
    }),

  adminGetById: adminProcedure
    .input(z.object({ reportPublicId: z.string().trim().min(1).max(32) }))
    .query(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "admin-report-read",
        maxRequests: 120,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many moderation detail requests. Please wait a moment.",
        });
      }

      try {
        return await getAdminReportById(input.reportPublicId);
      } catch (error) {
        mapReportError(error);
      }
    }),

  adminClaim: adminProcedure
    .input(z.object({ reportPublicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "admin-report-write",
        maxRequests: 60,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many moderation updates. Please wait a moment.",
        });
      }

      try {
        return await claimAdminReport(input.reportPublicId, ctx.user.id);
      } catch (error) {
        mapReportError(error);
      }
    }),

  adminUpdateStatus: adminProcedure
    .input(updateStatusSchema)
    .mutation(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "admin-report-write",
        maxRequests: 60,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many moderation updates. Please wait a moment.",
        });
      }

      try {
        return await updateAdminReportStatus(input.reportPublicId, ctx.user.id, {
          status: input.status,
          resolutionNote: input.resolutionNote ?? null,
        });
      } catch (error) {
        mapReportError(error);
      }
    }),
});
