import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { AnyD1Database } from "drizzle-orm/d1";
import superjson from "superjson";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { COOKIE_NAME } from "../shared/const";
import workerEntry from "../worker/index";
import type { DurableObjectNamespaceLike, DurableObjectStateLike } from "../worker/playbackTelemetryDo";
import { RateLimiterDO } from "../worker/rateLimiterDo";
import { createApp } from "./_core/index";
import { clearRateLimits } from "./_core/rateLimit";
import { closeDb } from "./db";
import type { R2BucketLike } from "./mediaR2";

type TestD1Database = AnyD1Database & {
  prepare(query: string): {
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    bind(...values: unknown[]): unknown;
  };
};

interface TestEnv {
  DB: TestD1Database;
  MEDIA: R2BucketLike;
  ASSETS: { fetch(req: Request): Promise<Response> };
  JWT_SECRET: string;
  MANUS_PROJECT_ID: string;
  NODE_ENV: string;
}

function createTestRateLimiterNs(): DurableObjectNamespaceLike {
  const instances = new Map<string, RateLimiterDO>();
  return {
    idFromName: (name: string) => name,
    get(id: unknown) {
      const key = String(id);
      let inst = instances.get(key);
      if (!inst) {
        const kv = new Map<string, unknown>();
        const state: DurableObjectStateLike = {
          storage: {
            async get<T = unknown>(k: string) { return kv.get(k) as T | undefined; },
            async put<T = unknown>(k: string, v: T) { kv.set(k, v); },
            async deleteAll() { kv.clear(); },
            async setAlarm() {},
          },
        };
        inst = new RateLimiterDO(state);
        instances.set(key, inst);
      }
      return {
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          inst!.fetch(input instanceof Request ? input : new Request(input.toString(), init)),
      };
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

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const firstPart = header.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return decodeURIComponent(firstPart.slice(name.length + 1));
    }
  }
  return null;
}

describe("Phase 39 Batch 1 — Cross-Runtime CSRF & Content-Type Defenses", () => {
  let proxy: PlatformProxy<TestEnv>;
  let tempXdgDir: string;
  let previousXdgConfigHome: string | undefined;
  const rateLimiterNs = createTestRateLimiterNs();

  const workerEnv = (extra?: Record<string, unknown>) => ({
    ASSETS: { fetch: async () => new Response("asset-ok", { status: 200 }) },
    DB: proxy.env.DB,
    MEDIA: proxy.env.MEDIA,
    RATE_LIMITER: rateLimiterNs,
    JWT_SECRET: "phase39-csrf-worker-secret-with-at-least-32-chars!",
    MANUS_PROJECT_ID: "mytube-phase39-csrf",
    NODE_ENV: "production",
    ...extra,
  });

  beforeAll(async () => {
    tempXdgDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-csrf-test-"));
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
    if (proxy) await proxy.dispose();
    if (previousXdgConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
    fs.rmSync(tempXdgDir, { recursive: true, force: true });
  });

  it("blocks cross-origin, null-origin, Sec-Fetch-Site, Referer, text/plain, and multipart/form-data CSRF on Worker", async () => {
    const env = workerEnv();
    const regRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://mytube.example.com",
          "Sec-Fetch-Site": "same-origin",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify(
          superjson.serialize({
            name: "CSRF Worker User",
            email: "csrfworker@example.com",
            password: "StrongPassword123!",
            handle: "csrfworker",
          })
        ),
      }),
      env
    );
    expect(regRes.status).toBe(200);
    const token = extractCookieValue(regRes.headers.getSetCookie(), COOKIE_NAME)!;
    const cookieHeader = `${COOKIE_NAME}=${token}`;

    // 1. Cross-origin Origin rejected on tRPC and Media routes (403)
    const crossOriginLogout = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example.net",
          Cookie: cookieHeader,
        },
        body: JSON.stringify(superjson.serialize(undefined)),
      }),
      env
    );
    expect(crossOriginLogout.status).toBe(403);

    // 2. Null Origin rejected (403)
    const nullOriginInit = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "null",
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ kind: "video", bucket: "videos", contentType: "video/mp4", fileSizeBytes: 64 }),
      }),
      env
    );
    expect(nullOriginInit.status).toBe(403);

    // 3. Missing Origin + Sec-Fetch-Site: cross-site / same-site rejected (403)
    for (const sfs of ["cross-site", "same-site"]) {
      const sfsRes = await workerEntry.fetch(
        new Request("https://mytube.example.com/api/trpc/history.clearAll", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Sec-Fetch-Site": sfs,
            Cookie: cookieHeader,
          },
          body: JSON.stringify(superjson.serialize(undefined)),
        }),
        env
      );
      expect(sfsRes.status).toBe(403);
    }

    // 4. Missing Origin + cross-origin Referer rejected (403)
    const refRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/history.clearAll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Referer: "https://evil.example.net/attack.html",
          Cookie: cookieHeader,
        },
        body: JSON.stringify(superjson.serialize(undefined)),
      }),
      env
    );
    expect(refRes.status).toBe(403);

    // 5. Missing Origin + CORS-safelisted text/plain on JSON media endpoints rejected (415)
    for (const mediaPath of [
      "/api/media/upload/init",
      "/api/media/upload/multipart/part",
      "/api/media/upload/multipart/complete",
      "/api/media/upload/multipart/abort",
      "/api/media/upload/complete",
    ]) {
      const textPlainRes = await workerEntry.fetch(
        new Request(`https://mytube.example.com${mediaPath}`, {
          method: "POST",
          headers: {
            "Content-Type": "text/plain;charset=UTF-8",
            Cookie: cookieHeader,
          },
          body: JSON.stringify({ kind: "video", bucket: "videos", contentType: "video/mp4", fileSizeBytes: 64 }),
        }),
        env
      );
      expect(textPlainRes.status).toBe(415);
    }

    // 6. CORS-safelisted multipart/form-data and application/x-www-form-urlencoded rejected on tRPC (415)
    const formData = new FormData();
    formData.set("x", "1");
    const multipartTrpc = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.logout", {
        method: "POST",
        headers: { Cookie: cookieHeader },
        body: formData,
      }),
      env
    );
    expect(multipartTrpc.status).toBe(415);

    const urlEncTrpc = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/history.clearAll", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: cookieHeader,
        },
        body: "foo=bar",
      }),
      env
    );
    expect(urlEncTrpc.status).toBe(415);

    // 7. Binary upload routes reject text/plain (415)
    const textBinRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/video", {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          Cookie: cookieHeader,
        },
        body: "not a video",
      }),
      env
    );
    expect(textBinRes.status).toBe(415);

    // 8. Session was NOT logged out by any CSRF attempt
    const meStillAuthed = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.me", {
        headers: { Cookie: cookieHeader },
      }),
      env
    );
    const meData = superjson.deserialize<{ email: string } | null>(
      ((await meStillAuthed.json()) as { result: { data: ReturnType<typeof superjson.serialize> } })
        .result.data
    );
    expect(meData?.email).toBe("csrfworker@example.com");

    // 9. Configured APP_ORIGIN allows explicit reverse-proxy/frontend origin while rejecting others
    const configuredEnv = workerEnv({ APP_ORIGIN: "https://app.mytube.test" });
    const configuredAllowed = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.mytube.test",
          "Sec-Fetch-Site": "same-origin",
          "CF-Connecting-IP": "203.0.113.10",
          Cookie: cookieHeader,
        },
        body: JSON.stringify({ kind: "image", bucket: "avatars", contentType: "image/png", fileSizeBytes: 64 }),
      }),
      configuredEnv
    );
    expect(configuredAllowed.status).toBe(200);

    // 10. Legitimate same-origin logout succeeds
    const validLogout = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://mytube.example.com",
          "Sec-Fetch-Site": "same-origin",
          Cookie: cookieHeader,
        },
        body: JSON.stringify(superjson.serialize(undefined)),
      }),
      env
    );
    expect(validLogout.status).toBe(200);
  });

  describe("Node Express adapter CSRF protections", () => {
    let tmpDir: string;
    let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
    let baseUrl = "";

    beforeEach(async () => {
      clearRateLimits();
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-csrf-node-"));
      vi.stubEnv("DATABASE_URL", path.join(tmpDir, "node.db"));
      vi.stubEnv("MEDIA_STORAGE_DIR", path.join(tmpDir, "media"));
      vi.stubEnv("JWT_SECRET", "phase39-node-csrf-test-secret-0123456789abcdef");
      vi.stubEnv("NODE_ENV", "test");

      const app = await createApp();
      await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
      });
      const addr = server!.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterEach(async () => {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
        server = null;
      }
      closeDb();
      vi.unstubAllEnvs();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("enforces same-origin, Sec-Fetch-Site, and Content-Type checks on Express tRPC and media routes", async () => {
      const reg = await fetch(`${baseUrl}/api/trpc/auth.register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
          "Sec-Fetch-Site": "same-origin",
        },
        body: JSON.stringify(
          superjson.serialize({
            name: "Node CSRF User",
            email: "nodecsrf@example.com",
            password: "StrongPassword123!",
            handle: "nodecsrf",
          })
        ),
      });
      expect(reg.status).toBe(200);
      const token = extractCookieValue(reg.headers.getSetCookie(), COOKIE_NAME)!;
      const cookieHeader = `${COOKIE_NAME}=${token}`;

      // Cross-origin form/JSON rejected
      const crossPost = await fetch(`${baseUrl}/api/trpc/auth.logout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://attacker.example",
          Cookie: cookieHeader,
        },
        body: JSON.stringify(superjson.serialize(undefined)),
      });
      expect(crossPost.status).toBe(403);

      // Multipart form-data CSRF on zero-input mutation rejected (415)
      const fd = new FormData();
      fd.set("x", "1");
      const mpRes = await fetch(`${baseUrl}/api/trpc/history.clearAll`, {
        method: "POST",
        headers: { Cookie: cookieHeader },
        body: fd,
      });
      expect(mpRes.status).toBe(415);

      // application/x-www-form-urlencoded rejected (415)
      const urlEncRes = await fetch(`${baseUrl}/api/trpc/auth.logout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: cookieHeader,
        },
        body: "a=1",
      });
      expect(urlEncRes.status).toBe(415);

      // text/plain on media upload rejected (415)
      const textMediaRes = await fetch(`${baseUrl}/api/media/upload/image`, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          Cookie: cookieHeader,
        },
        body: "bad",
      });
      expect(textMediaRes.status).toBe(415);

      // Missing Origin + Sec-Fetch-Site: cross-site rejected (403)
      const sfsCrossRes = await fetch(`${baseUrl}/api/trpc/auth.logout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "cross-site",
          Cookie: cookieHeader,
        },
        body: JSON.stringify(superjson.serialize(undefined)),
      });
      expect(sfsCrossRes.status).toBe(403);

      // Session remains intact, then same-origin logout succeeds (200)
      const meBefore = await fetch(`${baseUrl}/api/trpc/auth.me`, {
        headers: { Cookie: cookieHeader },
      });
      const userBefore = superjson.deserialize<{ email: string } | null>(
        ((await meBefore.json()) as { result: { data: ReturnType<typeof superjson.serialize> } })
          .result.data
      );
      expect(userBefore?.email).toBe("nodecsrf@example.com");

      const okLogout = await fetch(`${baseUrl}/api/trpc/auth.logout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
          "Sec-Fetch-Site": "same-origin",
          Cookie: cookieHeader,
        },
        body: JSON.stringify(superjson.serialize(undefined)),
      });
      expect(okLogout.status).toBe(200);
    });
  });
});
