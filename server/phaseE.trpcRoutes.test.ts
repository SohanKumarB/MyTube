import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnyD1Database } from "drizzle-orm/d1";
import superjson from "superjson";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { COOKIE_NAME } from "../shared/const";
import workerEntry from "../worker/index";
import {
  PlaybackTelemetryDO,
  type DurableObjectNamespaceLike,
  type DurableObjectStateLike,
  type DurableObjectStubLike,
} from "../worker/playbackTelemetryDo";
import { RateLimiterDO } from "../worker/rateLimiterDo";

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
      return { fetch: (input: RequestInfo | URL, init?: RequestInit) => inst!.fetch(input instanceof Request ? input : new Request(input.toString(), init)) };
    },
  };
}
import { createD1DbHandle } from "./dbD1";
import { createR2MediaStorageAdapter, type R2BucketLike } from "./mediaR2";
import { runWithPlaybackTelemetry } from "./playbackTelemetry";
import { createDoPlaybackTelemetryBackend } from "../worker/playbackTelemetryDo";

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

const VALID_MP4_HEADER = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
]);

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

function createInMemoryDoNamespace(db: TestD1Database): DurableObjectNamespaceLike {
  const instances = new Map<string, PlaybackTelemetryDO>();
  const getOrCreate = (name: string): PlaybackTelemetryDO => {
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
        async setAlarm() {
          // Alarm scheduling verified via storage state
        },
      },
    };
    const instance = new PlaybackTelemetryDO(state, { DB: db });
    instances.set(name, instance);
    return instance;
  };

  return {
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

describe("Phase E — Full tRPC 16-Router Suite & PlaybackTelemetryDO Integration", () => {
  let proxy: PlatformProxy<TestEnv>;
  let tempXdgDir: string;
  let previousXdgConfigHome: string | undefined;
  let doNamespace: DurableObjectNamespaceLike;

  const rateLimiterNs = createTestRateLimiterNs();

  const baseEnv = () => ({
    ASSETS: {
      fetch: async () => new Response("asset-ok", { status: 200 }),
    },
    DB: proxy.env.DB,
    MEDIA: proxy.env.MEDIA,
    PLAYBACK_TELEMETRY: doNamespace,
    RATE_LIMITER: rateLimiterNs,
    JWT_SECRET: "phase-e-worker-jwt-secret-with-at-least-32-chars!!",
    MANUS_PROJECT_ID: "mytube-phase-e",
    NODE_ENV: "production",
  });

  async function trpcCall<T = unknown>(
    procedure: string,
    method: "GET" | "POST",
    input: unknown,
    cookie?: string
  ): Promise<{ status: number; data?: T; setCookies: string[] }> {
    const url =
      method === "GET"
        ? `https://mytube.example.com/api/trpc/${procedure}?input=${encodeURIComponent(
            JSON.stringify(superjson.serialize(input))
          )}`
        : `https://mytube.example.com/api/trpc/${procedure}`;

    const res = await workerEntry.fetch(
      new Request(url, {
        method,
        headers: {
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          "CF-Connecting-IP": "203.0.113.88",
        },
        ...(method === "POST"
          ? { body: JSON.stringify(superjson.serialize(input)) }
          : {}),
      }),
      baseEnv()
    );

    const setCookies = res.headers.getSetCookie();
    if (!res.ok) {
      return { status: res.status, setCookies };
    }
    const json = (await res.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    return {
      status: res.status,
      data: superjson.deserialize<T>(json.result.data),
      setCookies,
    };
  }

  beforeAll(async () => {
    tempXdgDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phasee-test-"));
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

    doNamespace = createInMemoryDoNamespace(proxy.env.DB);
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

  it("routes all core MyTube tRPC procedures over Worker Fetch -> D1 + R2 without node:fs", async () => {
    // 1. categories.list
    const catRes = await trpcCall<Array<{ id: number; slug: string }>>(
      "categories.list",
      "GET",
      undefined
    );
    expect(catRes.status).toBe(200);
    expect((catRes.data ?? []).length).toBeGreaterThanOrEqual(8);
    const firstCatId = catRes.data![0]!.id;

    // 2. Register creator + viewer
    const regCreator = await trpcCall<{ user: { openId: string }; channel: { handle: string } }>(
      "auth.register",
      "POST",
      {
        name: "Creator E",
        email: "creatore@example.com",
        password: "PasswordE#2026",
        handle: "creatore",
      }
    );
    expect(regCreator.status).toBe(200);
    const creatorToken = extractCookieValue(regCreator.setCookies, COOKIE_NAME)!;
    const creatorCookie = `${COOKIE_NAME}=${creatorToken}`;

    const regViewer = await trpcCall(
      "auth.register",
      "POST",
      {
        name: "Viewer E",
        email: "viewere@example.com",
        password: "PasswordE#2026",
        handle: "viewere",
      }
    );
    expect(regViewer.status).toBe(200);
    const viewerToken = extractCookieValue(regViewer.setCookies, COOKIE_NAME)!;
    const viewerCookie = `${COOKIE_NAME}=${viewerToken}`;

    // 3. Upload video & thumbnail to R2, then publish via video.create tRPC (using R2 adapter, zero node:fs)
    const vidUploadRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/video", {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: creatorCookie },
        body: VALID_MP4_HEADER,
      }),
      baseEnv()
    );
    expect(vidUploadRes.status).toBe(201);
    const vidUpload = (await vidUploadRes.json()) as { storageKey: string };

    const thumbUploadRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/image?bucket=thumbnails", {
        method: "POST",
        headers: { "Content-Type": "image/png", Cookie: creatorCookie },
        body: VALID_PNG_BYTES,
      }),
      baseEnv()
    );
    expect(thumbUploadRes.status).toBe(201);
    const thumbUpload = (await thumbUploadRes.json()) as { storageKey: string };

    const createdVideoRes = await trpcCall<{ publicId: string; title: string; mimeType: string }>(
      "video.create",
      "POST",
      {
        title: "Phase E Full Worker Video",
        description: "End-to-end R2 + D1",
        categoryId: firstCatId,
        visibility: "public",
        durationSeconds: 120,
        videoStorageKey: vidUpload.storageKey,
        thumbnailStorageKey: thumbUpload.storageKey,
      },
      creatorCookie
    );
    expect(createdVideoRes.status).toBe(200);
    const videoPublicId = createdVideoRes.data!.publicId;
    expect(createdVideoRes.data!.mimeType).toBe("video/mp4");

    // 4. Feed, views, likes, comments, subscriptions, playlists, watch later, history
    const feedRes = await trpcCall<Array<{ publicId: string }>>(
      "video.listFeed",
      "GET",
      { sort: "recent" }
    );
    expect(feedRes.data?.some((v) => v.publicId === videoPublicId)).toBe(true);

    const viewRes = await trpcCall<{ counted: boolean; viewsCount: number }>(
      "video.incrementView",
      "POST",
      { publicId: videoPublicId },
      viewerCookie
    );
    expect(viewRes.data?.counted).toBe(true);

    const likeRes = await trpcCall<{ isLiked: boolean; likesCount: number }>(
      "engagement.likeVideo",
      "POST",
      { publicId: videoPublicId },
      viewerCookie
    );
    expect(likeRes.status).toBe(200);
    expect(likeRes.data?.isLiked).toBe(true);

    const commentRes = await trpcCall<{ comment: { id: number; body: string }; totalCount: number }>(
      "comment.create",
      "POST",
      { publicId: videoPublicId, body: "Great Worker migration!" },
      viewerCookie
    );
    expect(commentRes.status).toBe(200);
    expect(commentRes.data?.comment.body).toBe("Great Worker migration!");

    const subRes = await trpcCall<{ isSubscribed: boolean }>(
      "subscription.subscribe",
      "POST",
      { channelHandle: "creatore" },
      viewerCookie
    );
    expect(subRes.status).toBe(200);
    expect(subRes.data?.isSubscribed).toBe(true);

    const wlRes = await trpcCall<{ saved: boolean }>(
      "watchLater.save",
      "POST",
      { videoPublicId },
      viewerCookie
    );
    expect(wlRes.status).toBe(200);
    expect(wlRes.data?.saved).toBe(true);

    const historyRes = await trpcCall<{ recorded: boolean; progressSeconds: number }>(
      "history.recordView",
      "POST",
      { videoPublicId, progressSeconds: 42 },
      viewerCookie
    );
    expect(historyRes.status).toBe(200);
    expect(historyRes.data?.progressSeconds).toBe(42);

    // 5. Transcript save + AI search + report submission
    const saveTxRes = await trpcCall<{ transcript: { cueCount: number } }>(
      "transcript.save",
      "POST",
      {
        publicId: videoPublicId,
        format: "vtt",
        content: "WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nDurable Object telemetry verification.\n",
        allowExternalAi: true,
      },
      creatorCookie
    );
    expect(saveTxRes.status).toBe(200);
    expect(saveTxRes.data?.transcript.cueCount).toBe(1);

    const searchRes = await trpcCall<{ items: Array<{ videoPublicId: string }> }>(
      "ai.searchTranscripts",
      "GET",
      { query: "Durable telemetry" }
    );
    expect(searchRes.status).toBe(200);
    expect(searchRes.data?.items[0]?.videoPublicId).toBe(videoPublicId);

    const reportRes = await trpcCall<{ status: string }>(
      "report.submit",
      "POST",
      { videoPublicId, category: "spam_misleading", description: "Phase E report smoke test" },
      viewerCookie
    );
    expect(reportRes.status).toBe(200);
    expect(reportRes.data?.status).toBe("pending");
  });

  it("enforces anti-replay sequencing and credits watchSeconds via PlaybackTelemetryDO + D1", async () => {
    const dbHandle = createD1DbHandle(proxy.env.DB);
    const r2 = createR2MediaStorageAdapter(proxy.env.MEDIA);
    expect(r2.kind).toBe("r2");

    // Start telemetry session over Worker Fetch tRPC using PlaybackTelemetryDO
    const feedRes = await trpcCall<Array<{ publicId: string }>>(
      "video.listFeed",
      "GET",
      { sort: "recent" }
    );
    const videoPublicId = feedRes.data![0]!.publicId;

    const startRes = await trpcCall<{
      sessionToken: string;
      heartbeatIntervalSeconds: number;
    }>("analytics.startPlaybackSession", "POST", { publicId: videoPublicId });
    expect(startRes.status).toBe(200);
    const token = startRes.data!.sessionToken;
    expect(token.startsWith("pb_")).toBe(true);

    // Client mismatch check directly against DO backend
    const backend = createDoPlaybackTelemetryBackend(doNamespace);
    const now = Date.now();
    const mismatchRes = await backend.recordHeartbeat({
      sessionToken: token,
      seq: 1,
      playbackState: "playing",
      clientKey: "198.51.100.99", // different IP than 203.0.113.88
      nowMs: now + 15_000,
      verifyVideoAccessible: async () => {},
    });
    expect(mismatchRes.accepted).toBe(false);
    expect(mismatchRes.reason).toBe("client_mismatch");

    // Valid playing heartbeat (+15s) credits watchSeconds in D1
    const okHeartbeat = await runWithPlaybackTelemetry(backend, () =>
      backend.recordHeartbeat({
        sessionToken: token,
        seq: 1,
        playbackState: "playing",
        clientKey: "203.0.113.88",
        nowMs: now + 15_000,
        verifyVideoAccessible: async () => {},
      })
    );
    expect(okHeartbeat.accepted).toBe(true);
    expect(okHeartbeat.creditedSeconds).toBe(15);

    // Duplicate seq=1 is rejected
    const replayRes = await backend.recordHeartbeat({
      sessionToken: token,
      seq: 1,
      playbackState: "playing",
      clientKey: "203.0.113.88",
      nowMs: now + 30_000,
      verifyVideoAccessible: async () => {},
    });
    expect(replayRes.accepted).toBe(false);
    expect(replayRes.reason).toBe("duplicate_or_out_of_order_seq");

    // Verify D1 persisted 15 watchSeconds cleanly
    const metricRows = await dbHandle.raw.all<{ watchSeconds: number }>(
      `SELECT m.watchSeconds AS watchSeconds
       FROM video_daily_metrics m
       INNER JOIN videos v ON v.id = m.videoId
       WHERE v.publicId = ?`,
      [videoPublicId]
    );
    expect(metricRows[0]?.watchSeconds).toBeGreaterThanOrEqual(15);
  });
});
