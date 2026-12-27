import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import type { User } from "../../drizzle/schema";
import type { AppDbHandle } from "../dbAdapter";
import type { MediaStorageAdapter } from "../mediaAdapter";
import type { TrpcContext } from "./context";
import {
  formatClearCookieHeader,
  formatSetCookieHeader,
  getSessionCookieOptionsFromRequest,
  type SessionCookieOptions,
} from "./cookies";
import { readRuntimeEnv, type RuntimeEnvSource } from "./env";

export interface PlatformRequestContext {
  runtime: "node" | "cloudflare";
  clientIp: string;
  protocol: "http" | "https";
  host: string;
  forwardedProto: string;
  cookieHeader: string;
  authorizationHeader: string | null;
  path: string;
  env?: RuntimeEnvSource;
  db?: AppDbHandle;
  media?: MediaStorageAdapter;
  getSessionCookieOptions: () => SessionCookieOptions;
  setCookie: (
    name: string,
    value: string,
    options?: SessionCookieOptions & { maxAgeMs?: number }
  ) => void;
  clearCookie: (name: string, options?: SessionCookieOptions) => void;
}

export function createFetchContext(
  opts: Omit<FetchCreateContextFnOptions, "info"> & {
    info?: FetchCreateContextFnOptions["info"];
    env?: RuntimeEnvSource;
    db?: AppDbHandle;
    media?: MediaStorageAdapter;
    user?: User | null;
  }
): TrpcContext {
  const url = new URL(opts.req.url);
  const runtimeEnv = readRuntimeEnv(opts.env);
  const protocol = url.protocol === "http:" ? "http" : "https";
  const host = opts.req.headers.get("host") || url.host;
  const forwardedProto = opts.req.headers.get("x-forwarded-proto") || "";
  const cfConnectingIp = opts.req.headers.get("cf-connecting-ip")?.trim();
  const cookieHeader = opts.req.headers.get("cookie") ?? "";
  const authorizationHeader = opts.req.headers.get("authorization");

  const resolveCookieOptions = () =>
    getSessionCookieOptionsFromRequest(opts.req, runtimeEnv.isProduction);

  const platform: PlatformRequestContext = {
    runtime: "cloudflare",
    clientIp: cfConnectingIp || "local",
    protocol,
    host,
    forwardedProto,
    cookieHeader,
    authorizationHeader,
    path: url.pathname,
    env: opts.env,
    db: opts.db,
    media: opts.media,
    getSessionCookieOptions: resolveCookieOptions,
    setCookie: (name, value, options) => {
      const resolved = options ?? resolveCookieOptions();
      opts.resHeaders.append("Set-Cookie", formatSetCookieHeader(name, value, resolved));
    },
    clearCookie: (name, options) => {
      const resolved = options ?? resolveCookieOptions();
      opts.resHeaders.append("Set-Cookie", formatClearCookieHeader(name, resolved));
    },
  };

  const reqShim = {
    headers: {
      host,
      "x-forwarded-proto": forwardedProto,
      cookie: cookieHeader,
      ...(authorizationHeader ? { authorization: authorizationHeader } : {}),
    },
    protocol,
    path: url.pathname,
    ip: platform.clientIp,
  } as unknown as TrpcContext["req"];

  const resShim = {} as unknown as TrpcContext["res"];

  return {
    req: reqShim,
    res: resShim,
    user: opts.user ?? null,
    platform,
  };
}
