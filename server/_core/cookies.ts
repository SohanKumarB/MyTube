import type { CookieOptions, Request } from "express";
import { ENV } from "./env";

export function getSessionCookieOptions(req: Request): CookieOptions {
  const host = typeof req?.headers?.host === "string" ? req.headers.host.toLowerCase() : "";
  const forwardedProto =
    typeof req?.headers?.["x-forwarded-proto"] === "string"
      ? req.headers["x-forwarded-proto"].toLowerCase()
      : "";
  const isLocalHttp =
    !ENV.isProduction &&
    req?.protocol === "http" &&
    forwardedProto !== "https" &&
    (host.startsWith("localhost") || host.startsWith("127.0.0.1") || host.startsWith("[::1]"));

  if (isLocalHttp) {
    return { httpOnly: true, path: "/", sameSite: "lax", secure: false };
  }

  // Production and TLS proxy deployments always require Secure + SameSite=None.
  return { httpOnly: true, path: "/", sameSite: "none", secure: true };
}
