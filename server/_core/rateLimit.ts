import type { NextFunction, Request, Response } from "express";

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

export function checkRateLimit(identifier: string, options: RateLimitOptions): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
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
