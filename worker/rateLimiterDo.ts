import {
  RateLimiterUnavailableError,
  type DistributedRateLimiter,
  type RateLimitResult,
} from "../server/_core/rateLimit";
import type { DurableObjectNamespaceLike, DurableObjectStateLike } from "./playbackTelemetryDo";

interface StoredRateBucket {
  count: number;
  resetAt: number;
}

const MAX_STORAGE_RETRIES = 3;
const STORAGE_RETRY_BASE_MS = 15;

function isTransientSqliteError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.message} ${(err as { cause?: { message?: string } }).cause?.message ?? ""}`.toLowerCase()
      : String(err).toLowerCase();
  return (
    msg.includes("sqlite_busy") ||
    msg.includes("database is locked") ||
    msg.includes("busy") ||
    msg.includes("temporarily unavailable")
  );
}

async function withStorageRetry<T>(op: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_STORAGE_RETRIES; attempt += 1) {
    try {
      return await op();
    } catch (err) {
      lastError = err;
      if (!isTransientSqliteError(err) || attempt === MAX_STORAGE_RETRIES - 1) {
        throw err;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, STORAGE_RETRY_BASE_MS * (attempt + 1))
      );
    }
  }
  throw lastError;
}

type StorageWithOptionalDelete = DurableObjectStateLike["storage"] & {
  delete?: (key: string) => Promise<boolean | void>;
};

export class RateLimiterDO {
  private readonly state: DurableObjectStateLike;
  private cachedBucket: StoredRateBucket | null | undefined = undefined;
  private opChain: Promise<void> = Promise.resolve();

  constructor(state: DurableObjectStateLike) {
    this.state = state;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async loadBucket(): Promise<StoredRateBucket | null> {
    if (this.cachedBucket !== undefined) {
      return this.cachedBucket;
    }
    const stored = await withStorageRetry(() =>
      this.state.storage.get<StoredRateBucket>("bucket")
    );
    this.cachedBucket = stored ?? null;
    return this.cachedBucket;
  }

  private async deleteBucketStorage(): Promise<void> {
    const storage = this.state.storage as StorageWithOptionalDelete;
    await withStorageRetry(async () => {
      if (typeof storage.delete === "function") {
        await storage.delete("bucket");
      } else {
        await storage.deleteAll();
      }
    });
  }

  async alarm(): Promise<void> {
    try {
      await this.runSerialized(async () => {
        const now = Date.now();
        this.cachedBucket = undefined;
        const current = await this.loadBucket();
        if (current && current.resetAt > now) {
          // Preserve valid active rate-limit state if window has not expired yet.
          await withStorageRetry(() => this.state.storage.setAlarm(current.resetAt));
          return;
        }
        await this.deleteBucketStorage();
        this.cachedBucket = null;
      });
    } catch (error) {
      // Never allow alarm exceptions to crash and restart the Worker isolate.
      this.cachedBucket = undefined;
      console.error(
        "[RateLimiterDO] Alarm cleanup deferred after storage error:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/check" || request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }

    const body = (await request.json().catch(() => null)) as {
      maxRequests?: number;
      windowMs?: number;
      nowMs?: number;
    } | null;

    const maxRequests =
      typeof body?.maxRequests === "number" && Number.isInteger(body.maxRequests) && body.maxRequests > 0
        ? body.maxRequests
        : 1;
    const windowMs =
      typeof body?.windowMs === "number" && Number.isFinite(body.windowMs) && body.windowMs > 0
        ? body.windowMs
        : 60_000;
    const now =
      typeof body?.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();

    return this.runSerialized(async () => {
      try {
        const current = await this.loadBucket();

        if (!current || current.resetAt <= now) {
          const nextBucket: StoredRateBucket = {
            count: 1,
            resetAt: now + windowMs,
          };
          await withStorageRetry(async () => {
            await this.state.storage.put("bucket", nextBucket);
            await this.state.storage.setAlarm(nextBucket.resetAt);
          });
          this.cachedBucket = nextBucket;
          return Response.json({
            allowed: true,
            remaining: Math.max(0, maxRequests - 1),
            retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
          } satisfies RateLimitResult);
        }

        if (current.count >= maxRequests) {
          return Response.json({
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
          } satisfies RateLimitResult);
        }

        const updated: StoredRateBucket = {
          count: current.count + 1,
          resetAt: current.resetAt,
        };
        await withStorageRetry(() => this.state.storage.put("bucket", updated));
        this.cachedBucket = updated;

        return Response.json({
          allowed: true,
          remaining: Math.max(0, maxRequests - updated.count),
          retryAfterSeconds: Math.max(1, Math.ceil((updated.resetAt - now) / 1000)),
        } satisfies RateLimitResult);
      } catch (error) {
        this.cachedBucket = undefined;
        console.error(
          "[RateLimiterDO] Storage operation failed:",
          error instanceof Error ? error.message : String(error)
        );
        return Response.json(
          { error: "Rate limiter storage unavailable." },
          { status: 503 }
        );
      }
    });
  }
}

export function createDoRateLimiter(
  namespace: DurableObjectNamespaceLike
): DistributedRateLimiter {
  if (
    !namespace ||
    typeof namespace.idFromName !== "function" ||
    typeof namespace.get !== "function"
  ) {
    return async () => {
      throw new RateLimiterUnavailableError("Invalid RATE_LIMITER Durable Object binding.");
    };
  }

  return async (identifier, options) => {
    const key = `${options.keyPrefix}:${identifier}`;
    try {
      const stub = namespace.get(namespace.idFromName(key));
      const res = await stub.fetch("https://rate-limiter.internal/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxRequests: options.maxRequests,
          windowMs: options.windowMs,
        }),
      });
      if (!res.ok) {
        throw new RateLimiterUnavailableError(`RateLimiterDO check failed (${res.status}).`);
      }
      return (await res.json()) as RateLimitResult;
    } catch (error) {
      if (error instanceof RateLimiterUnavailableError) {
        throw error;
      }
      throw new RateLimiterUnavailableError("Distributed rate limiter check failed.");
    }
  };
}
