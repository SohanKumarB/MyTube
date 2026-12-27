import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { User } from "../../drizzle/schema";
import { getSessionCookieOptions, type SessionCookieOptions } from "./cookies";
import {
  createFetchContext,
  type PlatformRequestContext,
} from "./fetchContext";
import { sdk } from "./sdk";

export { createFetchContext, type PlatformRequestContext };

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: User | null;
  platform?: PlatformRequestContext;
};

export function createExpressPlatformContext(
  req: CreateExpressContextOptions["req"],
  res: CreateExpressContextOptions["res"]
): PlatformRequestContext {
  const host = typeof req?.headers?.host === "string" ? req.headers.host : "";
  const forwardedProto =
    typeof req?.headers?.["x-forwarded-proto"] === "string"
      ? req.headers["x-forwarded-proto"]
      : "";
  const protocol = req?.protocol === "http" ? "http" : "https";

  return {
    runtime: "node",
    clientIp: req.ip || req.socket?.remoteAddress || "local",
    protocol,
    host,
    forwardedProto,
    cookieHeader: typeof req.headers.cookie === "string" ? req.headers.cookie : "",
    authorizationHeader:
      typeof req.headers.authorization === "string" ? req.headers.authorization : null,
    path: req.path || "/",
    getSessionCookieOptions: () => {
      const opts = getSessionCookieOptions(req);
      return {
        httpOnly: opts.httpOnly ?? true,
        path: opts.path ?? "/",
        sameSite:
          opts.sameSite === "lax" || opts.sameSite === "strict" || opts.sameSite === "none"
            ? opts.sameSite
            : "none",
        secure: opts.secure ?? true,
      };
    },
    setCookie: (name, value, options) => {
      const cookieOptions = options ?? getSessionCookieOptions(req);
      res.cookie(name, value, {
        ...cookieOptions,
        ...(typeof options?.maxAgeMs === "number" ? { maxAge: options.maxAgeMs } : {}),
      });
    },
    clearCookie: (name, options) => {
      const cookieOptions = options ?? getSessionCookieOptions(req);
      const { maxAge: _ignored, ...clearOpts } = cookieOptions as SessionCookieOptions & {
        maxAge?: number;
      };
      res.clearCookie(name, clearOpts);
    },
  };
}

export async function createContext(
  opts: CreateExpressContextOptions
): Promise<TrpcContext> {
  let user: User | null = null;

  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch {
    // Authentication is optional for public procedures.
    user = null;
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
    platform: createExpressPlatformContext(opts.req, opts.res),
  };
}
