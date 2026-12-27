import { readRuntimeEnv, type RuntimeEnvSource } from "./env";

export type HeaderLookup =
  | Headers
  | Record<string, string | string[] | undefined>;

export interface CsrfCheckInput {
  method: string;
  pathname: string;
  headers: HeaderLookup;
  requestOrigin: string | null;
  envSource?: RuntimeEnvSource;
}

export interface CsrfCheckResult {
  ok: boolean;
  status?: 403 | 415;
  error?: string;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const SIMPLE_CORS_CONTENT_TYPES = new Set([
  "text/plain",
  "multipart/form-data",
  "application/x-www-form-urlencoded",
]);

function readHeader(headers: HeaderLookup, name: string): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    const val = (headers as Headers).get(name);
    return val === null ? undefined : val;
  }
  const rec = headers as Record<string, string | string[] | undefined>;
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(rec)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(val)) return val[0];
      return val;
    }
  }
  return undefined;
}

function normalizeHttpOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function collectAllowedOrigins(
  requestOrigin: string | null,
  envSource?: RuntimeEnvSource
): Set<string> {
  const allowed = new Set<string>();
  const reqNorm = normalizeHttpOrigin(requestOrigin);
  if (reqNorm) {
    allowed.add(reqNorm);
  }

  const runtimeEnv = readRuntimeEnv(envSource);
  const candidates = [
    runtimeEnv.appOrigin,
    ...runtimeEnv.allowedOrigins.split(","),
  ];
  for (const candidate of candidates) {
    const norm = normalizeHttpOrigin(candidate);
    if (norm) {
      allowed.add(norm);
    }
  }
  return allowed;
}

export function extractMediaType(contentTypeHeader: string | undefined): string {
  if (!contentTypeHeader) return "";
  return contentTypeHeader.split(";")[0]?.trim().toLowerCase() ?? "";
}

function isJsonMediaControlPath(pathname: string): boolean {
  return (
    pathname === "/api/media/upload/init" ||
    pathname === "/api/media/upload/complete" ||
    pathname.startsWith("/api/media/upload/multipart/")
  );
}

function isBinaryMediaUploadPath(pathname: string): boolean {
  return (
    pathname === "/api/media/upload/video" ||
    pathname === "/api/media/upload/image" ||
    pathname === "/api/media/upload/direct"
  );
}

/**
 * Enforces cross-site/origin CSRF checks and strict Content-Type allowlists
 * on state-changing API requests (tRPC and media upload routes) across both
 * Node/Express and Cloudflare Worker runtimes.
 */
export function verifySameOriginMutationRequest(
  input: CsrfCheckInput
): CsrfCheckResult {
  const method = input.method.toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return { ok: true };
  }

  // 1. Reject cross-site or non-same-origin browser requests via Sec-Fetch-Site.
  const secFetchSite = readHeader(input.headers, "sec-fetch-site")
    ?.trim()
    .toLowerCase();
  if (secFetchSite !== undefined && secFetchSite !== "") {
    if (secFetchSite !== "same-origin") {
      return {
        ok: false,
        status: 403,
        error: "Cross-site state-changing requests are not allowed.",
      };
    }
  }

  const allowedOrigins = collectAllowedOrigins(
    input.requestOrigin,
    input.envSource
  );

  // 2. Validate Origin (reject "null", malformed, or foreign origins).
  const rawOrigin = readHeader(input.headers, "origin");
  if (rawOrigin !== undefined) {
    const normalizedOrigin = normalizeHttpOrigin(rawOrigin);
    if (!normalizedOrigin || !allowedOrigins.has(normalizedOrigin)) {
      return {
        ok: false,
        status: 403,
        error: "Cross-origin state-changing requests are not allowed.",
      };
    }
  } else {
    // 3. When Origin is absent, validate Referer if present.
    const rawReferer = readHeader(input.headers, "referer");
    if (rawReferer !== undefined && rawReferer.trim() !== "") {
      const normalizedReferer = normalizeHttpOrigin(rawReferer);
      if (!normalizedReferer || !allowedOrigins.has(normalizedReferer)) {
        return {
          ok: false,
          status: 403,
          error: "Cross-origin referer is not allowed on state-changing requests.",
        };
      }
    }
  }

  // 4. Enforce strict Content-Type requirements to block CORS-safelisted simple CSRF.
  const mediaType = extractMediaType(readHeader(input.headers, "content-type"));

  if (
    input.pathname === "/api/trpc" ||
    input.pathname.startsWith("/api/trpc/")
  ) {
    if (mediaType !== "application/json") {
      return {
        ok: false,
        status: 415,
        error: "tRPC mutations require Content-Type: application/json.",
      };
    }
    return { ok: true };
  }

  if (isJsonMediaControlPath(input.pathname)) {
    if (mediaType !== "application/json") {
      return {
        ok: false,
        status: 415,
        error: "This endpoint requires Content-Type: application/json.",
      };
    }
    return { ok: true };
  }

  if (isBinaryMediaUploadPath(input.pathname)) {
    if (
      !mediaType ||
      SIMPLE_CORS_CONTENT_TYPES.has(mediaType) ||
      mediaType === "application/json" ||
      mediaType === "text/html"
    ) {
      return {
        ok: false,
        status: 415,
        error: "Binary upload requires a valid media Content-Type.",
      };
    }
    return { ok: true };
  }

  return { ok: true };
}
