import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";

export class RateLimiterUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message = "Distributed rate limiter is unavailable.") {
    super(message);
    this.name = "RateLimiterUnavailableError";
  }
}

function isWorkerRuntime(): boolean {
  return (
    typeof navigator !== "undefined" &&
    navigator.userAgent === "Cloudflare-Workers"
  );
}

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS_BEFORE_PRUNE = 250;

export interface RateLimitOptions {
  keyPrefix: string;
  maxRequests: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export type DistributedRateLimiter = (
  identifier: string,
  options: RateLimitOptions
) => Promise<RateLimitResult>;

const scopedRateLimiter = new AsyncLocalStorage<DistributedRateLimiter>();

export function runWithRateLimiter<T>(
  limiter: DistributedRateLimiter,
  fn: () => T
): T {
  return scopedRateLimiter.run(limiter, fn);
}

/**
 * Derives the client identifier solely from Express `req.ip` (which respects
 * Express's configured `trust proxy` setting) or socket remoteAddress—never
 * trusting raw `X-Forwarded-For` headers from untrusted clients.
 */
export function getClientKey(
  req: Partial<Pick<Request, "ip">> & { socket?: { remoteAddress?: string } }
): string {
  return req.ip || req.socket?.remoteAddress || "local";
}

export function pruneRateLimits(now: number = Date.now()): number {
  let removed = 0;
  for (const [key, bucket] of Array.from(buckets.entries())) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export function getRateLimitBucketCount(): number {
  return buckets.size;
}

export function checkRateLimit(
  identifier: string,
  options: RateLimitOptions
): RateLimitResult {
  const now = Date.now();
  if (buckets.size >= MAX_BUCKETS_BEFORE_PRUNE) {
    pruneRateLimits(now);
  }

  const key = `${options.keyPrefix}:${identifier}`;
  const current = buckets.get(key);

  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + options.windowMs });
    return {
      allowed: true,
      remaining: Math.max(0, options.maxRequests - 1),
      retryAfterSeconds: Math.ceil(options.windowMs / 1000),
    };
  }

  if (current.count >= options.maxRequests) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }

  current.count += 1;
  return {
    allowed: true,
    remaining: Math.max(0, options.maxRequests - current.count),
    retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
  };
}

export async function checkRateLimitDistributed(
  identifier: string,
  options: RateLimitOptions
): Promise<RateLimitResult> {
  const scoped = scopedRateLimiter.getStore();
  if (scoped) {
    return scoped(identifier, options);
  }
  if (isWorkerRuntime()) {
    throw new RateLimiterUnavailableError(
      "Distributed RATE_LIMITER binding is missing in Cloudflare Workers runtime."
    );
  }
  return checkRateLimit(identifier, options);
}

export function expressRateLimit(options: RateLimitOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = checkRateLimit(getClientKey(req), options);
    res.setHeader("X-RateLimit-Limit", String(options.maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      res.status(429).json({
        error: "Too many requests. Please wait and try again.",
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }
    next();
  };
}

export function clearRateLimits(keyPrefix?: string): void {
  if (!keyPrefix) {
    buckets.clear();
    return;
  }
  for (const key of Array.from(buckets.keys())) {
    if (key.startsWith(`${keyPrefix}:`)) {
      buckets.delete(key);
    }
  }
}
