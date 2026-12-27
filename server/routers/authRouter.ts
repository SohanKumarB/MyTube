import { COOKIE_NAME } from "@shared/const";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { getSessionCookieOptions } from "../_core/cookies";
import {
  createLocalSession,
  normalizeHandle,
  revokeLocalSession,
  SESSION_DURATION_MS,
} from "../_core/localAuth";
import { checkRateLimitDistributed, getClientKey } from "../_core/rateLimit";
import { sdk } from "../_core/sdk";
import { publicProcedure, router } from "../_core/trpc";
import * as db from "../dbCore";

const registerSchema = z.object({
  name: z.string().trim().min(2, "Display name must be at least 2 characters").max(60),
  email: z.string().trim().email("Enter a valid email address").max(320),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password is too long"),
  handle: z
    .string()
    .trim()
    .max(30)
    .optional()
    .refine(
      (val) => !val || normalizeHandle(val).length >= 3,
      "Channel handle must be at least 3 alphanumeric characters"
    ),
});

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address").max(320),
  password: z.string().min(1, "Password is required").max(128),
});

export const authRouter = router({
  me: publicProcedure.query((opts) => opts.ctx.user),

  register: publicProcedure.input(registerSchema).mutation(async ({ input, ctx }) => {
    const rate = await checkRateLimitDistributed(ctx.platform?.clientIp ?? getClientKey(ctx.req), {
      keyPrefix: "auth-register",
      maxRequests: 20,
      windowMs: 15 * 60 * 1000,
    });
    if (!rate.allowed) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "Too many registration attempts. Please try again later.",
      });
    }

    try {
      const { user, channel } = await db.registerLocalUser(input, ctx.platform?.db);
      const session = await createLocalSession(
        user.id,
        SESSION_DURATION_MS,
        ctx.platform?.db
      );
      if (ctx.platform) {
        ctx.platform.setCookie(COOKIE_NAME, session.token, {
          ...ctx.platform.getSessionCookieOptions(),
          maxAgeMs: SESSION_DURATION_MS,
        });
      } else {
        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(COOKIE_NAME, session.token, {
          ...cookieOptions,
          maxAge: SESSION_DURATION_MS,
        });
      }

      return { user, channel };
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === "EMAIL_TAKEN") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "An account with this email already exists.",
          });
        }
        if (error.message === "HANDLE_TAKEN") {
          throw new TRPCError({
            code: "CONFLICT",
            message: "That channel handle is already taken.",
          });
        }
        if (error.message === "INVALID_HANDLE") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Channel handle must contain at least 3 valid characters.",
          });
        }
      }
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unable to create account.",
      });
    }
  }),

  login: publicProcedure.input(loginSchema).mutation(async ({ input, ctx }) => {
    const rate = await checkRateLimitDistributed(ctx.platform?.clientIp ?? getClientKey(ctx.req), {
      keyPrefix: "auth-login",
      maxRequests: 25,
      windowMs: 15 * 60 * 1000,
    });
    if (!rate.allowed) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "Too many sign-in attempts. Please wait a few minutes.",
      });
    }

    const result = await db.authenticateLocalUser(input, ctx.platform?.db);
    if (!result) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Invalid email or password.",
      });
    }

    const session = await createLocalSession(
      result.user.id,
      SESSION_DURATION_MS,
      ctx.platform?.db
    );
    if (ctx.platform) {
      ctx.platform.setCookie(COOKIE_NAME, session.token, {
        ...ctx.platform.getSessionCookieOptions(),
        maxAgeMs: SESSION_DURATION_MS,
      });
    } else {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.cookie(COOKIE_NAME, session.token, {
        ...cookieOptions,
        maxAge: SESSION_DURATION_MS,
      });
    }

    return result;
  }),

  logout: publicProcedure.mutation(async ({ ctx }) => {
    const token = sdk.extractSessionToken(ctx.req);
    await revokeLocalSession(token, ctx.platform?.db);
    if (ctx.platform) {
      ctx.platform.clearCookie(COOKIE_NAME, ctx.platform.getSessionCookieOptions());
    } else {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
    }
    return {
      success: true,
    } as const;
  }),
});
