import { serialize as serializeCookie } from "cookie";
import type { CookieOptions, Request } from "express";
import { ENV } from "./env";

export interface SessionCookieOptions {
  httpOnly: boolean;
  path: string;
  sameSite: "lax" | "strict" | "none";
  secure: boolean;
}

export function isLoopbackHost(hostHeader: string): boolean {
  const lower = hostHeader.trim().toLowerCase();
  if (!lower) return false;
  if (lower === "[::1]" || lower.startsWith("[::1]:")) return true;
  const hostname = lower.split(":")[0];
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

export function getSessionCookieOptionsFromHeaders(options: {
  host?: string | null;
  forwardedProto?: string | null;
  protocol?: string | null;
  isProduction?: boolean;
}): SessionCookieOptions {
  const host = typeof options.host === "string" ? options.host : "";
  const forwardedProto =
    typeof options.forwardedProto === "string" ? options.forwardedProto.toLowerCase() : "";
  const protocol = typeof options.protocol === "string" ? options.protocol.toLowerCase() : "";
  const isProd = options.isProduction ?? ENV.isProduction;

  const isLocalHttp =
    !isProd &&
    protocol === "http" &&
    forwardedProto !== "https" &&
    isLoopbackHost(host);

  if (isLocalHttp) {
    return { httpOnly: true, path: "/", sameSite: "lax", secure: false };
  }

  // Production and TLS proxy deployments require HTTPS because Secure + SameSite=None
  // cookies are rejected by browsers over plain HTTP.
  return { httpOnly: true, path: "/", sameSite: "none", secure: true };
}

export function getSessionCookieOptions(req: Request): CookieOptions {
  const host = typeof req?.headers?.host === "string" ? req.headers.host : "";
  const forwardedProto =
    typeof req?.headers?.["x-forwarded-proto"] === "string"
      ? req.headers["x-forwarded-proto"]
      : "";
  return getSessionCookieOptionsFromHeaders({
    host,
    forwardedProto,
    protocol: req?.protocol,
    isProduction: ENV.isProduction,
  });
}

export function getSessionCookieOptionsFromRequest(
  request: globalThis.Request,
  isProduction?: boolean
): SessionCookieOptions {
  let protocol = "https";
  let fallbackHost = "";
  try {
    const url = new URL(request.url);
    protocol = url.protocol.replace(/:$/, "");
    fallbackHost = url.host;
  } catch {
    protocol = "https";
  }

  return getSessionCookieOptionsFromHeaders({
    host: request.headers.get("host") || fallbackHost,
    forwardedProto: request.headers.get("x-forwarded-proto"),
    protocol,
    isProduction,
  });
}

export function formatSetCookieHeader(
  name: string,
  value: string,
  options: SessionCookieOptions & { maxAgeMs?: number }
): string {
  return serializeCookie(name, value, {
    httpOnly: options.httpOnly,
    path: options.path,
    sameSite: options.sameSite,
    secure: options.secure,
    ...(typeof options.maxAgeMs === "number"
      ? { maxAge: Math.max(0, Math.floor(options.maxAgeMs / 1000)) }
      : {}),
  });
}

export function formatClearCookieHeader(
  name: string,
  options: SessionCookieOptions
): string {
  return serializeCookie(name, "", {
    httpOnly: options.httpOnly,
    path: options.path,
    sameSite: options.sameSite,
    secure: options.secure,
    maxAge: 0,
    expires: new Date(0),
  });
}
