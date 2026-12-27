import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnyD1Database } from "drizzle-orm/d1";
import superjson from "superjson";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import workerEntry from "../worker/index";
import type { DurableObjectNamespaceLike, DurableObjectStateLike, DurableObjectStubLike } from "../worker/playbackTelemetryDo";
import { createDoRateLimiter, RateLimiterDO } from "../worker/rateLimiterDo";

type TestD1Database = AnyD1Database & {
  prepare(query: string): {
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    bind(...values: unknown[]): unknown;
  };
};

interface TestEnv {
  DB: TestD1Database;
  ASSETS: { fetch(req: Request): Promise<Response> };
}

function createInMemoryRateLimiterNamespace(): {
  ns: DurableObjectNamespaceLike;
  instances: Map<string, RateLimiterDO>;
  alarmsScheduled: number[];
} {
  const instances = new Map<string, RateLimiterDO>();
  const alarmsScheduled: number[] = [];

  const getOrCreate = (name: string): RateLimiterDO => {
    const existing = instances.get(name);
    if (existing) return existing;
    const kv = new Map<string, unknown>();
    const state: DurableObjectStateLike = {
      storage: {
        async get<T = unknown>(key: string) {
          return kv.get(key) as T | undefined;
        },
        async put<T = unknown>(key: string, value: T) {
          kv.set(key, value);
        },
        async deleteAll() {
          kv.clear();
        },
        async setAlarm(scheduledTime: number | Date) {
          alarmsScheduled.push(
            typeof scheduledTime === "number" ? scheduledTime : scheduledTime.getTime()
          );
        },
      },
    };
    const instance = new RateLimiterDO(state);
    instances.set(name, instance);
    return instance;
  };

  return {
    instances,
    alarmsScheduled,
    ns: {
      idFromName(name: string) {
        return name;
      },
      get(id: unknown): DurableObjectStubLike {
        const instance = getOrCreate(String(id));
        return {
          fetch(input: RequestInfo | URL, init?: RequestInit) {
            const req =
              input instanceof Request ? input : new Request(input.toString(), init);
            return instance.fetch(req);
          },
        };
      },
    },
  };
}

function splitMigrationStatements(sqlText: string): string[] {
  const rawChunks = sqlText.includes("--> statement-breakpoint")
    ? sqlText.split("--> statement-breakpoint")
    : sqlText.split(/;\s*(?:\r?\n|$)/);

  return rawChunks
    .map((chunk) => chunk.trim())
    .filter((chunk) => {
      if (!chunk) return false;
      const nonCommentLines = chunk
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("--"));
      return nonCommentLines.length > 0;
    });
}

describe("Phase G — Distributed Rate Limiting via Durable Objects & Spoof-Resistant IP", () => {
  let proxy: PlatformProxy<TestEnv>;
  let tempXdgDir: string;
  let previousXdgConfigHome: string | undefined;

  beforeAll(async () => {
    tempXdgDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phaseg-test-"));
    previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tempXdgDir;

    proxy = await getPlatformProxy<TestEnv>({
      configPath: path.resolve(process.cwd(), "wrangler.jsonc"),
      persist: false,
    });

    const migrationsDir = path.resolve(process.cwd(), "drizzle-d1");
    const migrationFiles = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    for (const file of migrationFiles) {
      const sqlContent = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const statements = splitMigrationStatements(sqlContent);
      if (statements.length === 0) continue;
      const prepared = statements.map((stmt) => proxy.env.DB.prepare(stmt));
      await proxy.env.DB.batch(
        prepared as unknown as Parameters<AnyD1Database["batch"]>[0]
      );
    }
  }, 45_000);

  afterAll(async () => {
    if (proxy) {
      await proxy.dispose();
    }
    if (previousXdgConfigHome === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
    }
    fs.rmSync(tempXdgDir, { recursive: true, force: true });
  });

  it("enforces fixed-window counters, window expiry reset, and alarm cleanup inside RateLimiterDO", async () => {
    const { ns, instances, alarmsScheduled } = createInMemoryRateLimiterNamespace();
    const limiter = createDoRateLimiter(ns);

    const r1 = await limiter("198.51.100.5", { keyPrefix: "test-bucket", maxRequests: 2, windowMs: 60_000 });
    const r2 = await limiter("198.51.100.5", { keyPrefix: "test-bucket", maxRequests: 2, windowMs: 60_000 });
    const r3 = await limiter("198.51.100.5", { keyPrefix: "test-bucket", maxRequests: 2, windowMs: 60_000 });
    expect(r1).toMatchObject({ allowed: true, remaining: 1 });
    expect(r2).toMatchObject({ allowed: true, remaining: 0 });
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(alarmsScheduled.length).toBe(1);

    // Distinct IP has independent DO instance and counter
    const otherIp = await limiter("198.51.100.6", { keyPrefix: "test-bucket", maxRequests: 2, windowMs: 60_000 });
    expect(otherIp.allowed).toBe(true);
    expect(otherIp.remaining).toBe(1);

    // Simulating DO alarm expiry after the window has actually elapsed resets bucket cleanly
    await limiter("198.51.100.8", { keyPrefix: "short-bucket", maxRequests: 2, windowMs: 25 });
    await limiter("198.51.100.8", { keyPrefix: "short-bucket", maxRequests: 2, windowMs: 25 });
    await new Promise((resolve) => setTimeout(resolve, 45));
    const shortDo = instances.get("short-bucket:198.51.100.8")!;
    await shortDo.alarm();
    const afterAlarm = await limiter("198.51.100.8", { keyPrefix: "short-bucket", maxRequests: 2, windowMs: 60_000 });
    expect(afterAlarm).toMatchObject({ allowed: true, remaining: 1 });
  });

  it("enforces distributed auth-login 429 limits across requests and ignores X-Forwarded-For spoofing", async () => {
    const { ns } = createInMemoryRateLimiterNamespace();
    const env = {
      ASSETS: { fetch: async () => new Response("ok", { status: 200 }) },
      DB: proxy.env.DB,
      RATE_LIMITER: ns,
      JWT_SECRET: "phase-g-worker-jwt-secret-with-at-least-32-chars!!",
      MANUS_PROJECT_ID: "mytube-phase-g",
      NODE_ENV: "production",
    };

    const callLogin = async (cfIp: string, spoofedXff: string) => {
      return workerEntry.fetch(
        new Request("https://mytube.example.com/api/trpc/auth.login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": cfIp,
            "X-Forwarded-For": spoofedXff,
          },
          body: JSON.stringify(
            superjson.serialize({
              email: "nobody@example.com",
              password: "wrong-password",
            })
          ),
        }),
        env
      );
    };

    // 25 login attempts allowed per 15m per CF-Connecting-IP even with rotating X-Forwarded-For
    for (let i = 0; i < 25; i += 1) {
      const res = await callLogin("203.0.113.15", `10.0.0.${i + 1}`);
      expect(res.status).toBe(401);
    }

    // 26th attempt from same CF-Connecting-IP (with new spoofed X-Forwarded-For) MUST be rate-limited (429)
    const blockedRes = await callLogin("203.0.113.15", "10.0.99.99");
    expect(blockedRes.status).toBe(429);

    // Different CF-Connecting-IP is unaffected
    const otherRes = await callLogin("203.0.113.16", "10.0.99.99");
    expect(otherRes.status).toBe(401);
  });

  it("fails closed when RATE_LIMITER is missing or invalid, serializes concurrent checks, and recovers safely from SQLITE_BUSY/alarm errors", async () => {
    // 1. Missing or malformed RATE_LIMITER binding in Worker must fail closed (never fall back to memory)
    const missingEnv = {
      ASSETS: { fetch: async () => new Response("ok", { status: 200 }) },
      DB: proxy.env.DB,
      MEDIA: proxy.env.MEDIA,
      JWT_SECRET: "phase-g-worker-jwt-secret-with-at-least-32-chars!!",
      MANUS_PROJECT_ID: "mytube-phase-g",
      NODE_ENV: "production",
    };

    const failLogin = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
        body: JSON.stringify(
          superjson.serialize({ email: "nobody@example.com", password: "wrong-password" })
        ),
      }),
      missingEnv
    );
    expect(failLogin.status).toBe(500);

    const failUploadInit = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
        body: JSON.stringify({
          kind: "image",
          bucket: "thumbnails",
          contentType: "image/png",
          fileSizeBytes: 64,
        }),
      }),
      {
        ...missingEnv,
        RATE_LIMITER: { bad: true } as unknown as DurableObjectNamespaceLike,
      }
    );
    expect(failUploadInit.status).toBe(503);

    // 2. Concurrent requests serialize properly inside RateLimiterDO (no lost increments)
    const { ns: concNs } = createInMemoryRateLimiterNamespace();
    const concLimiter = createDoRateLimiter(concNs);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        concLimiter("203.0.113.77", { keyPrefix: "concurrent", maxRequests: 3, windowMs: 60_000 })
      )
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    expect(results.filter((r) => !r.allowed)).toHaveLength(7);

    // 3. Transient SQLITE_BUSY_RECOVERY on storage recovers via retry; active state is preserved in early alarm; persistent alarm error does not throw
    const kv = new Map<string, unknown>();
    let failGetRemaining = 1;
    let deleteCount = 0;
    let alarmReschedules = 0;
    let failDeleteAll = false;

    const busyState: DurableObjectStateLike = {
      storage: {
        async get<T = unknown>(key: string) {
          if (failGetRemaining > 0) {
            failGetRemaining -= 1;
            throw new Error("database is locked: SQLITE_BUSY (extended: SQLITE_BUSY_RECOVERY)");
          }
          return kv.get(key) as T | undefined;
        },
        async put<T = unknown>(key: string, value: T) {
          kv.set(key, value);
        },
        async deleteAll() {
          if (failDeleteAll) {
            throw new Error("SQLITE_BUSY_RECOVERY persistent");
          }
          deleteCount += 1;
          kv.clear();
        },
        async setAlarm() {
          alarmReschedules += 1;
        },
      },
    };

    const resilientDo = new RateLimiterDO(busyState);
    const checkAfterBusy = await resilientDo.fetch(
      new Request("https://rate-limiter.internal/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxRequests: 5, windowMs: 60_000 }),
      })
    );
    expect(checkAfterBusy.status).toBe(200);
    expect(await checkAfterBusy.json()).toMatchObject({ allowed: true, remaining: 4 });

    // Trigger alarm while window is still active -> active bucket MUST NOT be deleted
    await resilientDo.alarm();
    expect(deleteCount).toBe(0);
    expect(alarmReschedules).toBeGreaterThanOrEqual(2);

    // Force bucket expiry then test persistent delete error inside alarm() -> catches cleanly without unhandled throw
    await kv.set("bucket", { count: 2, resetAt: Date.now() - 1000 });
    failDeleteAll = true;
    await expect(resilientDo.alarm()).resolves.toBeUndefined();
  });
});
