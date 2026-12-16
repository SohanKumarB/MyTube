import type { CookieOptions, Request } from "express";
import { ENV } from "./env";

function isLoopbackHost(hostHeader: string): boolean {
  const lower = hostHeader.trim().toLowerCase();
  if (!lower) return false;
  if (lower === "[::1]" || lower.startsWith("[::1]:")) return true;
  const hostname = lower.split(":")[0];
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

export function getSessionCookieOptions(req: Request): CookieOptions {
  const host = typeof req?.headers?.host === "string" ? req.headers.host : "";
  const forwardedProto =
    typeof req?.headers?.["x-forwarded-proto"] === "string"
      ? req.headers["x-forwarded-proto"].toLowerCase()
      : "";
  const isLocalHttp =
    !ENV.isProduction &&
    req?.protocol === "http" &&
    forwardedProto !== "https" &&
    isLoopbackHost(host);

  if (isLocalHttp) {
    return { httpOnly: true, path: "/", sameSite: "lax", secure: false };
  }

  // Production and TLS proxy deployments require HTTPS because Secure + SameSite=None
  // cookies are rejected by browsers over plain HTTP.
  return { httpOnly: true, path: "/", sameSite: "none", secure: true };
}
