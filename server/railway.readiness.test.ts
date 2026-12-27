import express from "express";
import { build as esbuild } from "esbuild";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mediaUploads, moderationAuditLogs, videos } from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
import { getAIProviders } from "./_core/ai/providers";
import { runWithRuntimeEnv } from "./_core/env";
import { createApp, createGracefulShutdownHandler } from "./_core/index";
import { clearRateLimits } from "./_core/rateLimit";
import { serveStatic } from "./_core/staticServe";
import { blockVideo, restoreVideo, setVideoVisibility } from "./adminDb";
import {
  closeDb,
  deleteVideoAndCollectMedia,
  getDb,
  getNodeDbHandle,
  pruneAbandonedMediaUploads,
} from "./db";
import { createNodeMediaStorageAdapter, resolveSafeStoragePath } from "./mediaStorage";
import { upsertCreatorTranscript } from "./transcriptDb";

function makeMp4(payload = "RAILWAY-MP4"): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x6d, 0x70, 0x34, 0x31,
  ]);
  return Buffer.concat([header, Buffer.from(payload, "utf8")]);
}

function makePng(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  ]);
}

function extractCookie(setCookie: string | null): string {
  if (!setCookie) throw new Error("Missing Set-Cookie");
  const m = new RegExp(`${COOKIE_NAME}=([^;]+)`).exec(setCookie);
  if (!m?.[1]) throw new Error("Cookie token missing");
  return m[1];
}

async function trpcCall(
  baseUrl: string,
  proc: string,
  opts: { method?: "GET" | "POST"; input?: unknown; cookie?: string } = {}
) {
  const method = opts.method ?? "POST";
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = `${COOKIE_NAME}=${opts.cookie}`;
  let url = `${baseUrl}/api/trpc/${proc}`;
  let body: string | undefined;
  if (method === "GET") {
    if (opts.input !== undefined) {
      url += `?input=${encodeURIComponent(JSON.stringify(superjson.serialize(opts.input)))}`;
    }
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(superjson.serialize(opts.input ?? null));
  }
  const res = await fetch(url, { method, headers, body });
  const raw = (await res.json()) as any;
  const json =
    raw?.result?.data !== undefined ? superjson.deserialize(raw.result.data) : raw;
  return { status: res.status, headers: res.headers, json, raw };
}

describe("Railway Deployment Compatibility & Security Fixes", () => {
  let tmpDir: string;
  let dbPath: string;
  let mediaDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-railway-"));
    dbPath = path.join(tmpDir, "db", "mytube.db");
    mediaDir = path.join(tmpDir, "media");

    vi.stubEnv("DATABASE_URL", dbPath);
    vi.stubEnv("MEDIA_STORAGE_DIR", mediaDir);
    vi.stubEnv("JWT_SECRET", "railway-readiness-test-secret-with-32-chars!!");
    vi.stubEnv("NODE_ENV", "test");

    const app = await createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server!.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    closeDb();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("sets private, no-store on unlisted videos/thumbnails, strips upload filePath, and handles zero-byte files safely", async () => {
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Media Owner", email: "media@rail.test", password: "Password123!" },
    });
    expect(reg.status).toBe(200);
    const cookie = extractCookie(reg.headers.get("set-cookie"));

    // Upload video, thumbnail, and avatar: none must expose internal filesystem filePath
    const vidUpRes = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makeMp4(),
    });
    expect(vidUpRes.status).toBe(201);
    const vidUp = (await vidUpRes.json()) as Record<string, unknown>;
    expect(vidUp.filePath).toBeUndefined();
    expect(typeof vidUp.storageKey).toBe("string");

    const thumbUpRes = await fetch(`${baseUrl}/api/media/upload/image?bucket=thumbnails`, {
      method: "POST",
      headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makePng(),
    });
    expect(thumbUpRes.status).toBe(201);
    const thumbUp = (await thumbUpRes.json()) as Record<string, unknown>;
    expect(thumbUp.filePath).toBeUndefined();

    const avUpRes = await fetch(`${baseUrl}/api/media/upload/image?bucket=avatars`, {
      method: "POST",
      headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makePng(),
    });
    expect(avUpRes.status).toBe(201);
    const avUp = (await avUpRes.json()) as Record<string, unknown>;
    expect(avUp.filePath).toBeUndefined();
    expect(String(avUp.url)).toMatch(/^\/api\/media\/asset\/avatars\//);

    // Public video & thumbnail allow public caching
    const pubCreated = await trpcCall(baseUrl, "video.create", {
      cookie,
      input: {
        title: "Public Video",
        visibility: "public",
        durationSeconds: 10,
        videoStorageKey: vidUp.storageKey,
        thumbnailStorageKey: thumbUp.storageKey,
      },
    });
    expect(pubCreated.status).toBe(200);
    const pubId = pubCreated.json.publicId as string;

    const pubVidStream = await fetch(`${baseUrl}/api/media/video/${pubId}`);
    expect(pubVidStream.status).toBe(200);
    expect(pubVidStream.headers.get("cache-control")).toBe("public, max-age=3600");

    const pubThumbStream = await fetch(`${baseUrl}/api/media/thumbnail/${pubId}`);
    expect(pubThumbStream.status).toBe(200);
    expect(pubThumbStream.headers.get("cache-control")).toBe("public, max-age=86400");

    // Unlisted video & thumbnail MUST enforce private, no-store
    const vidUp2 = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
        body: makeMp4(),
      })
    ).json()) as { storageKey: string };
    const thumbUp2 = (await (
      await fetch(`${baseUrl}/api/media/upload/image?bucket=thumbnails`, {
        method: "POST",
        headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${cookie}` },
        body: makePng(),
      })
    ).json()) as { storageKey: string };

    const unlCreated = await trpcCall(baseUrl, "video.create", {
      cookie,
      input: {
        title: "Unlisted Video",
        visibility: "unlisted",
        durationSeconds: 10,
        videoStorageKey: vidUp2.storageKey,
        thumbnailStorageKey: thumbUp2.storageKey,
      },
    });
    expect(unlCreated.status).toBe(200);
    const unlId = unlCreated.json.publicId as string;

    const unlVidStream = await fetch(`${baseUrl}/api/media/video/${unlId}`);
    expect(unlVidStream.status).toBe(200);
    expect(unlVidStream.headers.get("cache-control")).toBe("private, no-store");

    const unlThumbStream = await fetch(`${baseUrl}/api/media/thumbnail/${unlId}`);
    expect(unlThumbStream.status).toBe(200);
    expect(unlThumbStream.headers.get("cache-control")).toBe("private, no-store");

    // Zero-byte file range adapter check never passes negative end to fs.createReadStream
    const adapter = createNodeMediaStorageAdapter(mediaDir);
    await adapter.put("videos/empty-zero-byte.mp4", new Uint8Array(0), "video/mp4");
    const emptyUnranged = await adapter.getRange("videos/empty-zero-byte.mp4");
    expect(emptyUnranged?.size).toBe(0);
    const emptyRanged = await adapter.getRange("videos/empty-zero-byte.mp4", { offset: 0, length: 10 });
    expect(emptyRanged).toBeNull();
  });

  it("enforces bounded, idempotent, race-safe abandoned upload cleanup", async () => {
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Cleanup Owner", email: "cleanup@rail.test", password: "Password123!" },
    });
    const cookie = extractCookie(reg.headers.get("set-cookie"));

    const keys: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const up = (await (
        await fetch(`${baseUrl}/api/media/upload/video`, {
          method: "POST",
          headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
          body: makeMp4(`CLEANUP-${i}`),
        })
      ).json()) as { storageKey: string };
      keys.push(up.storageKey);
    }

    const db = await getDb();
    const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await db.update(mediaUploads).set({ createdAt: oldDate });

    // Claim key #0 concurrently before cleanup runs so it must survive cleanup
    await db
      .update(mediaUploads)
      .set({ claimedAt: new Date(), claimedByEntity: "video:claimed" })
      .where(eq(mediaUploads.storageKey, keys[0]!));

    // Bounded cleanup: limit 2 deletes only 2 of the 3 unclaimed stale rows
    const pass1 = await pruneAbandonedMediaUploads(24 * 60 * 60 * 1000, { limit: 2 });
    expect(pass1).toBe(2);

    // Next pass deletes the remaining 1 unclaimed stale row
    const pass2 = await pruneAbandonedMediaUploads(24 * 60 * 60 * 1000, { limit: 2 });
    expect(pass2).toBe(1);

    // Idempotent repeat does nothing and preserves the claimed file
    const pass3 = await pruneAbandonedMediaUploads(24 * 60 * 60 * 1000, { limit: 2 });
    expect(pass3).toBe(0);

    expect(fs.existsSync(resolveSafeStoragePath(keys[0]!, mediaDir))).toBe(true);
    expect(fs.existsSync(resolveSafeStoragePath(keys[1]!, mediaDir))).toBe(false);
    expect(fs.existsSync(resolveSafeStoragePath(keys[2]!, mediaDir))).toBe(false);
    expect(fs.existsSync(resolveSafeStoragePath(keys[3]!, mediaDir))).toBe(false);
  });

  it("handles graceful shutdown deduplication, idle socket close, DB close, and bounded timeout", async () => {
    const events: string[] = [];
    const exits: number[] = [];

    const fakeServer = {
      close(cb?: (err?: Error) => void) {
        events.push("server.close");
        cb?.();
        return this as never;
      },
      closeIdleConnections() {
        events.push("server.closeIdleConnections");
      },
    };

    const handler = createGracefulShutdownHandler({
      server: fakeServer,
      stopWorker: async () => {
        events.push("stopWorker");
      },
      closeDatabase: () => {
        events.push("closeDb");
      },
      timeoutMs: 2000,
      onExit: (code) => {
        exits.push(code);
      },
    });

    // Repeated calls share one shutdown flow and execute steps in strict order
    await Promise.all([handler(), handler(), handler()]);
    expect(events).toEqual([
      "stopWorker",
      "server.closeIdleConnections",
      "server.close",
      "closeDb",
    ]);
    expect(exits).toEqual([0]);

    // Stalled server.close hits bounded timeout and exits cleanly with 1 after closing DB
    const timeoutExits: number[] = [];
    let forceClosed = false;
    let dbClosedOnTimeout = false;
    const hungHandler = createGracefulShutdownHandler({
      server: {
        close() {
          return this as never;
        },
        closeAllConnections() {
          forceClosed = true;
        },
      },
      stopWorker: async () => {},
      closeDatabase: () => {
        dbClosedOnTimeout = true;
      },
      timeoutMs: 120,
      onExit: (code) => {
        timeoutExits.push(code);
      },
    });
    void hungHandler();
    await new Promise((r) => setTimeout(r, 220));
    expect(forceClosed).toBe(true);
    expect(dbClosedOnTimeout).toBe(true);
    expect(timeoutExits).toEqual([1]);
  });

  it("enforces admin audit changes() = 1 guard, preserves FTS5 on blocked delete, and honors Gemini model config", async () => {
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Admin Target", email: "admtarget@rail.test", password: "Password123!" },
    });
    const cookie = extractCookie(reg.headers.get("set-cookie"));
    const ownerUser = reg.json.user;

    const vidUp = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
        body: makeMp4(),
      })
    ).json()) as { storageKey: string };

    const created = await trpcCall(baseUrl, "video.create", {
      cookie,
      input: {
        title: "Moderation Target",
        visibility: "public",
        durationSeconds: 30,
        videoStorageKey: vidUp.storageKey,
      },
    });
    const publicId = created.json.publicId as string;

    const db = await getDb();
    const [vidRow] = await db.select().from(videos).where(eq(videos.publicId, publicId)).limit(1);

    await upsertCreatorTranscript(ownerUser, {
      publicId,
      format: "vtt",
      content: "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nProtected FTS5 token.\n",
    });

    // Concurrent blockVideo race: only 1 succeeds and at most 1 audit log row is written
    const blockRace = await Promise.allSettled([
      blockVideo(publicId, ownerUser.id, { reason: "Policy check 1" }),
      blockVideo(publicId, ownerUser.id, { reason: "Policy check 2" }),
    ]);
    expect(blockRace.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(blockRace.filter((r) => r.status === "rejected")).toHaveLength(1);

    const auditRowsAfterBlock = await db
      .select()
      .from(moderationAuditLogs)
      .where(eq(moderationAuditLogs.videoId, vidRow!.id));
    expect(auditRowsAfterBlock).toHaveLength(1);

    // Blocked video delete rejects AND preserves FTS5 index for future restore
    await expect(deleteVideoAndCollectMedia(publicId, ownerUser.id, false)).rejects.toThrow(
      "VIDEO_BLOCKED"
    );
    const handle = await getNodeDbHandle();
    const docFts = await handle.raw.all<{ fullText: string }>(
      "SELECT fullText FROM video_transcript_fts WHERE videoId = ?",
      [vidRow!.id]
    );
    const segFts = await handle.raw.all<{ text: string }>(
      "SELECT text FROM video_transcript_segment_fts WHERE videoId = ?",
      [vidRow!.id]
    );
    expect(docFts).toHaveLength(1);
    expect(segFts).toHaveLength(1);

    await restoreVideo(publicId, ownerUser.id, { reason: "Restored cleanly" });
    await setVideoVisibility(publicId, ownerUser.id, {
      visibility: "unlisted",
      reason: "Moved unlisted cleanly",
    });

    // GeminiProvider respects runtime GEMINI_MODEL="gemini-2.5-flash" instead of overriding to 2.0
    const origFetch = globalThis.fetch;
    let calledUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calledUrl = typeof input === "string" ? input : input.toString();
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Gemini ok" }] } }],
      });
    }) as typeof fetch;

    try {
      await runWithRuntimeEnv(
        {
          GEMINI_API_KEY: "test-gemini-key-placeholder",
          GEMINI_MODEL: "gemini-2.5-flash",
        },
        async () => {
          const gemini = getAIProviders().find((p) => p.id === "gemini")!;
          const result = await gemini.generateText({
            prompt: "Summarize",
            maxTokens: 100,
          });
          expect(result.ok).toBe(true);
          if (result.ok) {
            expect(result.model).toBe("gemini-2.5-flash");
          }
          expect(calledUrl).toContain("models/gemini-2.5-flash:generateContent");
        }
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("5. separates Vite-free production static serving, preserves SPA fallback, excludes devDependencies from bundle, and keeps dev/Cloudflare config intact", async () => {
    const publicDir = path.join(tmpDir, "public");
    fs.mkdirSync(path.join(publicDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(publicDir, "index.html"), "<!doctype html><html><body>MyTube SPA</body></html>");
    fs.writeFileSync(path.join(publicDir, "assets", "app.js"), "console.log('mytube');");

    const staticApp = express();
    serveStatic(staticApp, publicDir);
    const staticServer = createServer(staticApp);
    await new Promise<void>((resolve) => staticServer.listen(0, "127.0.0.1", resolve));
    const staticPort = (staticServer.address() as AddressInfo).port;
    const staticBase = `http://127.0.0.1:${staticPort}`;

    try {
      const rootRes = await fetch(`${staticBase}/`);
      expect(rootRes.status).toBe(200);
      expect(await rootRes.text()).toContain("MyTube SPA");

      const assetRes = await fetch(`${staticBase}/assets/app.js`);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("content-type")).toContain("javascript");
      expect(await assetRes.text()).toContain("mytube");

      const spaRes = await fetch(`${staticBase}/study`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain("MyTube SPA");

      const notFoundRes = await fetch(`${staticBase}/404`);
      expect(notFoundRes.status).toBe(404);
      expect(await notFoundRes.text()).toContain("MyTube SPA");
    } finally {
      await new Promise<void>((resolve) => staticServer.close(() => resolve()));
    }

    // Verify bundled Node entry contains zero top-level static imports of devDependencies
    const bundleResult = await esbuild({
      entryPoints: [path.resolve(process.cwd(), "server/_core/index.ts")],
      platform: "node",
      packages: "external",
      bundle: true,
      format: "esm",
      write: false,
    });
    const bundledCode = bundleResult.outputFiles[0]?.text ?? "";
    expect(bundledCode.length).toBeGreaterThan(0);

    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8")
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const prodDeps = new Set(Object.keys(pkg.dependencies ?? {}));
    const nodeBuiltins = new Set([
      "http",
      "https",
      "fs",
      "path",
      "crypto",
      "stream",
      "url",
      "util",
      "os",
      "events",
      "buffer",
      "net",
      "tls",
      "zlib",
      "child_process",
    ]);

    const staticImportRe = /^import\s+(?:.+?\s+from\s+)?["']([^"']+)["'];?$/gm;
    const externalTopLevelImports: string[] = [];
    for (const match of bundledCode.matchAll(staticImportRe)) {
      const spec = match[1]!;
      if (spec.startsWith("node:") || spec.startsWith(".")) continue;
      const pkgName = spec.startsWith("@")
        ? spec.split("/").slice(0, 2).join("/")
        : spec.split("/")[0]!;
      if (nodeBuiltins.has(pkgName)) continue;
      externalTopLevelImports.push(pkgName);
    }

    for (const pkgName of externalTopLevelImports) {
      expect(prodDeps.has(pkgName), `Top-level import '${pkgName}' must be in dependencies`).toBe(
        true
      );
    }
    for (const devOnly of [
      "vite",
      "@builder.io/vite-plugin-jsx-loc",
      "@tailwindcss/vite",
      "@vitejs/plugin-react",
    ]) {
      expect(externalTopLevelImports).not.toContain(devOnly);
    }
    expect(bundledCode).not.toContain("// vite.config.ts");
    expect(bundledCode).not.toContain("vitePluginManusDebugCollector");
    expect(bundledCode).not.toContain("nodeViteConfig");

    // Verify setupVite loads Vite dynamically in development mode with MYTUBE_BUILD_TARGET=node
    vi.resetModules();
    let observedBuildTargetDuringLoad: string | undefined;
    const fakeMiddleware = vi.fn((_req: unknown, _res: unknown, next: () => void) => next());
    const transformIndexHtml = vi.fn(async (_url: string, html: string) => `${html}<!--vite-->`);
    const ssrFixStacktrace = vi.fn();
    const createServerMock = vi.fn(async () => ({
      middlewares: fakeMiddleware,
      transformIndexHtml,
      ssrFixStacktrace,
    }));
    const loadConfigFromFileMock = vi.fn(async () => {
      observedBuildTargetDuringLoad = process.env.MYTUBE_BUILD_TARGET;
      return {
        path: "vite.config.ts",
        config: { root: "client" },
        dependencies: [],
      };
    });

    vi.doMock("vite", () => ({
      createServer: createServerMock,
      loadConfigFromFile: loadConfigFromFileMock,
    }));

    const originalBuildTarget = process.env.MYTUBE_BUILD_TARGET;
    delete process.env.MYTUBE_BUILD_TARGET;
    try {
      const { setupVite } = await import("./_core/vite");
      const devApp = express();
      const devServer = createServer(devApp);
      await setupVite(devApp, devServer);

      expect(loadConfigFromFileMock).toHaveBeenCalledTimes(1);
      expect(observedBuildTargetDuringLoad).toBe("node");
      expect(process.env.MYTUBE_BUILD_TARGET).toBeUndefined();
      expect(createServerMock).toHaveBeenCalledWith(
        expect.objectContaining({
          root: "client",
          configFile: false,
          appType: "custom",
          server: expect.objectContaining({ middlewareMode: true }),
        })
      );

      await new Promise<void>((resolve) => devServer.listen(0, "127.0.0.1", resolve));
      try {
        const devPort = (devServer.address() as AddressInfo).port;
        const devRes = await fetch(`http://127.0.0.1:${devPort}/`);
        expect(devRes.status).toBe(200);
        expect(await devRes.text()).toContain("<!--vite-->");
        expect(fakeMiddleware).toHaveBeenCalled();
        expect(transformIndexHtml).toHaveBeenCalled();
      } finally {
        await new Promise<void>((resolve) => devServer.close(() => resolve()));
      }
    } finally {
      if (originalBuildTarget === undefined) {
        delete process.env.MYTUBE_BUILD_TARGET;
      } else {
        process.env.MYTUBE_BUILD_TARGET = originalBuildTarget;
      }
      vi.doUnmock("vite");
      vi.resetModules();
    }

    // Verify Cloudflare vite.config default environment config remains intact
    const viteConfigMod = await import("../vite.config");
    const cfConfigFactory = viteConfigMod.default as unknown as () => Promise<{
      environments?: { worker?: unknown; client?: unknown };
    }>;
    const cfConfig = await cfConfigFactory();
    expect(cfConfig.environments?.worker).toBeDefined();
    expect(cfConfig.environments?.client).toBeDefined();
  });
});
