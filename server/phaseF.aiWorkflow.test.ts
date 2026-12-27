import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnyD1Database } from "drizzle-orm/d1";
import superjson from "superjson";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { COOKIE_NAME } from "../shared/const";
import workerEntry from "../worker/index";
import type { DurableObjectNamespaceLike, DurableObjectStateLike } from "../worker/playbackTelemetryDo";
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
import { setAIProvidersForTesting, type AIProvider } from "./_core/ai";
import type { AiJobQueueBinding, AiJobQueueMessage, QueueBatchMessageLike } from "./aiQueueDispatcher";
import { createD1DbHandle } from "./dbD1";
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

const VALID_MP4_HEADER = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
]);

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

describe("Phase F — Cloudflare Queues AI Job Dispatch, Consent Guards & Cron Recovery", () => {
  let proxy: PlatformProxy<TestEnv>;
  let tempXdgDir: string;
  let previousXdgConfigHome: string | undefined;
  let sentMessages: AiJobQueueMessage[] = [];
  let providerCalls = 0;

  const mockQueue: AiJobQueueBinding = {
    async send(msg) {
      sentMessages.push(msg);
    },
    async sendBatch(batch) {
      for (const item of batch) {
        sentMessages.push(item.body);
      }
    },
  };

  const rateLimiterNs = createTestRateLimiterNs();

  const baseEnv = (withQueue = true) => ({
    ASSETS: { fetch: async () => new Response("ok", { status: 200 }) },
    DB: proxy.env.DB,
    MEDIA: proxy.env.MEDIA,
    RATE_LIMITER: rateLimiterNs,
    ...(withQueue ? { AI_JOBS_QUEUE: mockQueue } : {}),
    JWT_SECRET: "phase-f-worker-jwt-secret-with-at-least-32-chars!!",
    MANUS_PROJECT_ID: "mytube-phase-f",
    NODE_ENV: "production",
  });

  async function trpcCall<T = unknown>(
    procedure: string,
    method: "GET" | "POST",
    input: unknown,
    cookie?: string,
    options?: { waitUntilPromises?: Promise<unknown>[]; withQueue?: boolean }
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
          "CF-Connecting-IP": "198.51.100.77",
        },
        ...(method === "POST"
          ? { body: JSON.stringify(superjson.serialize(input)) }
          : {}),
      }),
      baseEnv(options?.withQueue ?? true),
      options?.waitUntilPromises
        ? { waitUntil: (p) => options.waitUntilPromises!.push(p) }
        : undefined
    );

    const setCookies = res.headers.getSetCookie();
    if (!res.ok) return { status: res.status, setCookies };
    const json = (await res.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    return {
      status: res.status,
      data: superjson.deserialize<T>(json.result.data),
      setCookies,
    };
  }

  function makeMockAiProvider(mode: "success" | "retryable-error" = "success"): AIProvider {
    return {
      id: "openai",
      label: "Mock OpenAI",
      priority: 1,
      isAvailable: () => true,
      async generateText(request) {
        providerCalls += 1;
        if (mode === "retryable-error") {
          return {
            ok: false,
            code: "AI_PROVIDER_ERROR",
            provider: "openai",
            message: "Mock transient 503",
            retryable: true,
          };
        }
        const fullPrompt = `${request.systemPrompt ?? ""}\n${request.prompt}`;
        if (fullPrompt.includes("chapter") || fullPrompt.includes("chapters")) {
          return {
            ok: true,
            provider: "openai",
            model: "mock-gpt",
            text: JSON.stringify({
              skippedNoTimestamps: false,
              chapters: [
                { startSeconds: 0, title: "Queue Foundations", summary: "Intro to job IDs" },
                { startSeconds: 15, title: "Consent Enforcement", summary: "Safe revocation checks" },
              ],
            }),
          };
        }
        if (fullPrompt.includes("learning") || fullPrompt.includes("revision")) {
          return {
            ok: true,
            provider: "openai",
            model: "mock-gpt",
            text: JSON.stringify({
              insufficientContext: false,
              summaryParagraph: "Concise learning guide on Workers queues and durable D1 state.",
              keyConcepts: [
                { term: "Transactional Outbox", definition: "DB state written before queue dispatch" },
              ],
              revisionPoints: ["Durable D1 state machine backs queue retries cleanly"],
              openQuestionsOrGaps: ["How are stale leases recovered after worker interruption?"],
            }),
          };
        }
        return {
          ok: true,
          provider: "openai",
          model: "mock-gpt",
          text: JSON.stringify({
            insufficientContext: false,
            overview: "Cloudflare Queues and D1 handle durable AI processing.",
            keyTakeaways: [
              "Queued job IDs keep payloads small",
              "Consent is re-checked before execution",
            ],
            keyConcepts: ["Cloudflare Queues", "Transactional Outbox"],
          }),
        };
      },
    };
  }

  beforeAll(async () => {
    tempXdgDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phasef-test-"));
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
    setAIProvidersForTesting(null);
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

  beforeEach(() => {
    sentMessages = [];
    providerCalls = 0;
    setAIProvidersForTesting([makeMockAiProvider("success")]);
  });

  async function seedVideoWithTranscript(handle: string, email: string) {
    const reg = await trpcCall(
      "auth.register",
      "POST",
      { name: handle, email, password: "PasswordF#2026", handle }
    );
    const cookie = `${COOKIE_NAME}=${extractCookieValue(reg.setCookies, COOKIE_NAME)!}`;

    const upRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/video", {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: cookie },
        body: VALID_MP4_HEADER,
      }),
      baseEnv()
    );
    const up = (await upRes.json()) as { storageKey: string };

    const vid = await trpcCall<{ publicId: string }>(
      "video.create",
      "POST",
      {
        title: `AI Queue Test ${handle}`,
        visibility: "public",
        durationSeconds: 120,
        videoStorageKey: up.storageKey,
      },
      cookie
    );
    const videoPublicId = vid.data!.publicId;

    await trpcCall(
      "transcript.save",
      "POST",
      {
        publicId: videoPublicId,
        format: "vtt",
        content: [
          "WEBVTT",
          "",
          "00:00:00.000 --> 00:00:15.000",
          "Welcome to distributed Cloudflare Queues architecture where D1 stores durable job state and external consent flags safely across retries.",
          "",
          "00:00:15.000 --> 00:00:45.000",
          "Always keep queue payloads limited to job identifiers and recheck creator consent before calling any external AI model or committing artifacts to SQLite.",
          "",
          "00:00:45.000 --> 00:01:20.000",
          "When transcripts change mid-flight or consent is revoked, queued and active jobs are deterministically cancelled so stale summaries never publish.",
        ].join("\n"),
        allowExternalAi: true,
      },
      cookie
    );

    return { cookie, videoPublicId };
  }

  it("enqueues ID-only queue messages, executes Queue consumer, and enforces consent revocation & retry", async () => {
    const { cookie, videoPublicId } = await seedVideoWithTranscript("queueowner", "queue@example.com");

    // 1. Trigger single summary job via tRPC -> verifies queue receives ONLY IDs
    const genRes = await trpcCall<{ job: { publicId: string; status: string } }>(
      "ai.generateArtifact",
      "POST",
      { publicId: videoPublicId, artifactType: "summary" },
      cookie
    );
    expect(genRes.status).toBe(200);
    expect(sentMessages).toHaveLength(1);
    expect(Object.keys(sentMessages[0]!).sort()).toEqual([
      "artifactType",
      "jobPublicId",
      "videoPublicId",
    ]);

    // 2. Consume queue batch cleanly -> commits artifact to D1 and acks message
    const ackedIds: string[] = [];
    const retriedIds: string[] = [];
    const messages: QueueBatchMessageLike<unknown>[] = sentMessages.map((body) => ({
      body,
      ack: () => ackedIds.push(body.jobPublicId),
      retry: () => retriedIds.push(body.jobPublicId),
    }));

    await workerEntry.queue({ messages }, baseEnv());
    expect(ackedIds).toEqual([genRes.data!.job.publicId]);
    expect(retriedIds).toEqual([]);
    expect(providerCalls).toBe(1);

    const intelRes = await trpcCall<{
      artifacts: Array<{ artifactType: string; payload: { overview?: string } }>;
    }>("ai.getVideoIntelligence", "GET", { publicId: videoPublicId });
    const summaryArt = intelRes.data?.artifacts.find((a) => a.artifactType === "summary");
    expect(summaryArt?.payload.overview).toContain("Cloudflare Queues");

    // 3. Consent revocation cancels queued job before Queue consumer touches AI provider
    sentMessages = [];
    providerCalls = 0;
    const notesGenRes = await trpcCall<{ job: { publicId: string } }>(
      "ai.generateArtifact",
      "POST",
      { publicId: videoPublicId, artifactType: "learning_notes" },
      cookie
    );
    expect(sentMessages).toHaveLength(1);

    // Creator revokes consent BEFORE queue delivery
    await trpcCall(
      "transcript.updateConsent",
      "POST",
      { publicId: videoPublicId, allowExternalAi: false },
      cookie
    );

    const revokedAcks: string[] = [];
    await workerEntry.queue(
      {
        messages: [
          {
            body: sentMessages[0]!,
            ack: () => revokedAcks.push(sentMessages[0]!.jobPublicId),
            retry: () => {},
          },
        ],
      },
      baseEnv()
    );
    expect(revokedAcks).toEqual([notesGenRes.data!.job.publicId]);
    expect(providerCalls).toBe(0); // Provider NEVER called after consent revoked

    // 4. Retryable provider error requeues in D1 and calls msg.retry()
    await trpcCall(
      "transcript.updateConsent",
      "POST",
      { publicId: videoPublicId, allowExternalAi: true },
      cookie
    );
    sentMessages = [];
    setAIProvidersForTesting([makeMockAiProvider("retryable-error")]);
    const chapRes = await trpcCall<{ job: { publicId: string } }>(
      "ai.generateArtifact",
      "POST",
      { publicId: videoPublicId, artifactType: "chapters" },
      cookie
    );
    const retryAcks: string[] = [];
    const retryCalls: string[] = [];
    await workerEntry.queue(
      {
        messages: [
          {
            body: sentMessages[0]!,
            ack: () => retryAcks.push(chapRes.data!.job.publicId),
            retry: () => retryCalls.push(chapRes.data!.job.publicId),
          },
        ],
      },
      baseEnv()
    );
    expect(retryCalls).toEqual([chapRes.data!.job.publicId]);
    expect(retryAcks).toEqual([]);

    // Re-deliver retried message with healthy provider -> completes and acks cleanly
    setAIProvidersForTesting([makeMockAiProvider("success")]);
    const finalAcks: string[] = [];
    await workerEntry.queue(
      {
        messages: [
          {
            body: sentMessages[0]!,
            ack: () => finalAcks.push(chapRes.data!.job.publicId),
            retry: () => {},
          },
        ],
      },
      baseEnv()
    );
    expect(finalAcks).toEqual([chapRes.data!.job.publicId]);
  });

  it("supports Workers Free waitUntil fallback and recovers stale leases in Cron scheduled()", async () => {
    const { cookie, videoPublicId } = await seedVideoWithTranscript("freeplan", "freeplan@example.com");
    const dbHandle = createD1DbHandle(proxy.env.DB);

    // Workers Free fallback (no AI_JOBS_QUEUE binding): uses executionCtx.waitUntil
    const waitUntilPromises: Promise<unknown>[] = [];
    const genFree = await trpcCall<{ job: { publicId: string } }>(
      "ai.generateArtifact",
      "POST",
      { publicId: videoPublicId, artifactType: "summary" },
      cookie,
      { withQueue: false, waitUntilPromises }
    );
    expect(genFree.status).toBe(200);
    expect(waitUntilPromises.length).toBe(1);
    await Promise.all(waitUntilPromises);

    const intelFree = await trpcCall<{
      artifacts: Array<{ artifactType: string; payload: { overview?: string } }>;
    }>("ai.getVideoIntelligence", "GET", { publicId: videoPublicId });
    const freeSummary = intelFree.data?.artifacts.find((a) => a.artifactType === "summary");
    expect(freeSummary?.payload.overview).toContain("Cloudflare Queues");

    // Simulate a crashed Worker leaving a stale "processing" job, then verify Cron recovers & completes it
    const staleGen = await trpcCall<{ job: { publicId: string } }>(
      "ai.generateArtifact",
      "POST",
      { publicId: videoPublicId, artifactType: "chapters" },
      cookie,
      { withQueue: true } // keep in queue without waitUntil draining it immediately
    );
    const oldLockedMs = Date.now() - 10 * 60 * 1000;
    await dbHandle.raw.run(
      `UPDATE video_ai_jobs
       SET status = 'processing', leaseOwner = 'dead-worker', lockedAt = ?, attempts = 1
       WHERE publicId = ?`,
      [oldLockedMs, staleGen.data!.job.publicId]
    );

    await workerEntry.scheduled({ cron: "0 * * * *" }, baseEnv(false));

    const jobRow = await dbHandle.raw.get<{ status: string }>(
      "SELECT status FROM video_ai_jobs WHERE publicId = ?",
      [staleGen.data!.job.publicId]
    );
    expect(jobRow?.status).toBe("completed");
  });
});
