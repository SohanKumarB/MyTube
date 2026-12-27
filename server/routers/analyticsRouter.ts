import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as analyticsDb from "../analyticsDb";
import { checkRateLimitDistributed, getClientKey } from "../_core/rateLimit";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { recordPlaybackHeartbeat, startPlaybackSession } from "../playbackTelemetry";
import { SocialError } from "../socialDb";

function mapAnalyticsError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof SocialError) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Analytics operation failed." });
}

export const analyticsRouter = router({
  startPlaybackSession: publicProcedure
    .input(z.object({ publicId: z.string().trim().min(1).max(32) }))
    .mutation(async ({ input, ctx }) => {
      const clientKey = ctx.platform?.clientIp ?? getClientKey(ctx.req);
      const rate = await checkRateLimitDistributed(clientKey, {
        keyPrefix: "playback-session-start",
        maxRequests: 60,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many playback telemetry sessions started.",
        });
      }

      try {
        return await startPlaybackSession(input.publicId, ctx.user, clientKey);
      } catch (error) {
        mapAnalyticsError(error);
      }
    }),

  recordPlaybackHeartbeat: publicProcedure
    .input(
      z.object({
        sessionToken: z.string().trim().min(10).max(80),
        seq: z.number().int().min(1).max(10_000),
        playbackState: z.enum(["playing", "paused", "ended", "buffering", "inactive"]),
        positionSeconds: z.number().min(0).max(60 * 60 * 24).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const clientKey = ctx.platform?.clientIp ?? getClientKey(ctx.req);
      const rate = await checkRateLimitDistributed(clientKey, {
        keyPrefix: "playback-heartbeat",
        maxRequests: 120,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        return {
          accepted: false,
          creditedSeconds: 0,
          totalSessionCreditedSeconds: 0,
          dayKey: new Date().toISOString().slice(0, 10),
          reason: "throttled" as const,
        };
      }

      try {
        return await recordPlaybackHeartbeat(input, ctx.user, clientKey);
      } catch (error) {
        mapAnalyticsError(error);
      }
    }),

  getCreatorOverview: protectedProcedure
    .input(
      z
        .object({
          range: z.enum(["7d", "30d", "90d", "all"]).default("30d"),
          granularity: z.enum(["day", "week"]).default("day"),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      try {
        return await analyticsDb.getCreatorOverview(ctx.user.id, input ?? {});
      } catch (error) {
        mapAnalyticsError(error);
      }
    }),

  getVideoPerformance: protectedProcedure
    .input(
      z.object({
        publicId: z.string().trim().min(1).max(32),
        range: z.enum(["7d", "30d", "90d", "all"]).default("30d"),
        granularity: z.enum(["day", "week"]).default("day"),
      })
    )
    .query(async ({ input, ctx }) => {
      try {
        return await analyticsDb.getVideoPerformance(ctx.user.id, input.publicId, {
          range: input.range,
          granularity: input.granularity,
        });
      } catch (error) {
        mapAnalyticsError(error);
      }
    }),

  compareVideos: protectedProcedure
    .input(
      z.object({
        publicIds: z.array(z.string().trim().min(1).max(32)).min(1).max(5),
        range: z.enum(["7d", "30d", "90d", "all"]).default("30d"),
        granularity: z.enum(["day", "week"]).default("day"),
      })
    )
    .query(async ({ input, ctx }) => {
      const rate = await checkRateLimitDistributed(`user:${ctx.user.id}`, {
        keyPrefix: "analytics-compare",
        maxRequests: 60,
        windowMs: 60_000,
      });
      if (!rate.allowed) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Too many comparison queries. Please wait a moment.",
        });
      }

      try {
        return await analyticsDb.compareVideos(ctx.user.id, input.publicIds, {
          range: input.range,
          granularity: input.granularity,
        });
      } catch (error) {
        mapAnalyticsError(error);
      }
    }),
});
