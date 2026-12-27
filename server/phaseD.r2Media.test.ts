import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnyD1Database } from "drizzle-orm/d1";
import superjson from "superjson";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { runWithDbHandle } from "./dbAdapter";
import { createD1DbHandle } from "./dbD1";
import {
  createChannelForUser,
  createVideoWithClaimedUploads,
  getUserByOpenId,
  recordPendingUpload,
  upsertUser,
} from "./dbCore";
import {
  buildCanonicalQueryString,
  completeR2MultipartUpload,
  presignR2Url,
} from "./_core/r2Presign";
import { createR2MediaStorageAdapter, type R2BucketLike } from "./mediaR2";
import { upsertCreatorTranscript } from "./transcriptDb";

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
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // ....ftyp
  0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, // mp42....
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d, // mp42isom
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
  0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
]);

const SPOOFED_AVIF_HEADER = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00, // ftypavif
]);

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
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

describe("Phase D — Cloudflare R2 Media Storage, Direct Uploads, Streaming & Cron", () => {
  let proxy: PlatformProxy<TestEnv>;
  let tempXdgDir: string;
  let previousXdgConfigHome: string | undefined;

  const rateLimiterNs = createTestRateLimiterNs();

  const baseEnv = (extra?: Record<string, unknown>) => ({
    ASSETS: {
      fetch: async () => new Response("asset-ok", { status: 200 }),
    },
    DB: proxy.env.DB,
    MEDIA: proxy.env.MEDIA,
    RATE_LIMITER: rateLimiterNs,
    JWT_SECRET: "phase-d-worker-jwt-secret-with-at-least-32-chars!!",
    MANUS_PROJECT_ID: "mytube-phase-d",
    NODE_ENV: "production",
    ...extra,
  });

  async function registerAndGetCookie(email: string, handle: string): Promise<{
    cookie: string;
    openId: string;
  }> {
    const req = new Request("https://mytube.example.com/api/trpc/auth.register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      },
      body: JSON.stringify(
        superjson.serialize({
          name: handle,
          email,
          password: "MediaPassword123!",
          handle,
        })
      ),
    });
    const res = await workerEntry.fetch(req, baseEnv());
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    const data = superjson.deserialize<{ user: { openId: string } }>(json.result.data);
    const token = extractCookieValue(res.headers.getSetCookie(), COOKIE_NAME);
    expect(token).toBeTruthy();
    return {
      cookie: `${COOKIE_NAME}=${token}`,
      openId: data.user.openId,
    };
  }

  beforeAll(async () => {
    tempXdgDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phased-test-"));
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

  it("uploads via worker-direct R2 flow, rejects spoofed AVIF magic bytes, and generates SigV4 presigned URLs", async () => {
    const env = baseEnv();
    const { cookie } = await registerAndGetCookie("r2owner@example.com", "r2owner");

    // 1. Unauthenticated upload rejected
    const unauthRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "video", bucket: "videos", contentType: "video/mp4", fileSizeBytes: 40 }),
      }),
      env
    );
    expect(unauthRes.status).toBe(401);

    // 2. Spoofed >95MB without S3 creds returns 503 (never tries buffering huge upload through Worker)
    const oversizedDirectRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          "CF-Connecting-IP": "198.51.100.10",
        },
        body: JSON.stringify({
          kind: "video",
          bucket: "videos",
          contentType: "video/mp4",
          fileSizeBytes: 120 * 1024 * 1024,
        }),
      }),
      env
    );
    expect(oversizedDirectRes.status).toBe(503);

    // 3. Init + direct worker-emulated R2 PUT with valid MP4 header
    const initRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          "CF-Connecting-IP": "198.51.100.11",
        },
        body: JSON.stringify({
          kind: "video",
          bucket: "videos",
          contentType: "video/mp4",
          fileSizeBytes: VALID_MP4_HEADER.byteLength,
        }),
      }),
      env
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { mode: string; storageKey: string; uploadUrl: string };
    expect(initJson.mode).toBe("worker-direct");
    expect(initJson.storageKey.startsWith("videos/")).toBe(true);

    // Reject spoofed AVIF uploaded into reserved key
    const spoofPutRes = await workerEntry.fetch(
      new Request(`https://mytube.example.com${initJson.uploadUrl}`, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4", Cookie: cookie },
        body: SPOOFED_AVIF_HEADER,
      }),
      env
    );
    expect(spoofPutRes.status).toBe(400);

    // Upload real MP4 header bytes into R2
    const validPutRes = await workerEntry.fetch(
      new Request(`https://mytube.example.com${initJson.uploadUrl}`, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4", Cookie: cookie },
        body: VALID_MP4_HEADER,
      }),
      env
    );
    expect(validPutRes.status).toBe(201);
    const putJson = (await validPutRes.json()) as { storageKey: string; mimeType: string; fileSizeBytes: number };
    expect(putJson.mimeType).toBe("video/mp4");
    expect(putJson.fileSizeBytes).toBe(VALID_MP4_HEADER.byteLength);

    // 4. Presigned PUT mode + R2 /complete magic-byte verification
    const presignEnv = baseEnv({
      R2_ACCOUNT_ID: "acc1234567890",
      R2_ACCESS_KEY_ID: "AKIAEXAMPLE123",
      R2_SECRET_ACCESS_KEY: "secret-key-example-for-sigv4-signing",
      R2_BUCKET_NAME: "mytube-media",
    });
    const presignInitRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          "CF-Connecting-IP": "198.51.100.12",
        },
        body: JSON.stringify({
          kind: "image",
          bucket: "thumbnails",
          contentType: "image/png",
          fileSizeBytes: VALID_PNG_BYTES.byteLength,
        }),
      }),
      presignEnv
    );
    expect(presignInitRes.status).toBe(200);
    const presignInit = (await presignInitRes.json()) as {
      mode: string;
      storageKey: string;
      uploadUrl: string;
    };
    expect(presignInit.mode).toBe("presigned-put");
    expect(presignInit.uploadUrl).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
    expect(presignInit.uploadUrl).toContain("X-Amz-Signature=");

    // Simulate client having uploaded PNG directly to R2 presigned URL, then call /complete
    await proxy.env.MEDIA.put(presignInit.storageKey, VALID_PNG_BYTES, {
      httpMetadata: { contentType: "image/png" },
    });

    const completeRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ storageKey: presignInit.storageKey, declaredMime: "image/png" }),
      }),
      presignEnv
    );
    expect(completeRes.status).toBe(201);
    const completed = (await completeRes.json()) as {
      storageKey: string;
      mimeType: string;
      fileSizeBytes: number;
      url?: string;
    };
    expect(completed.mimeType).toBe("image/png");
    expect(completed.fileSizeBytes).toBe(VALID_PNG_BYTES.byteLength);
    expect(completed.url).toBeUndefined(); // Thumbnails must never expose /api/media/asset
  });

  it("streams R2 video/thumbnail ranges (206/416/HEAD), enforces privacy/blocked guards, serves captions, and cleans orphans in cron", async () => {
    const env = baseEnv();
    const dbHandle = createD1DbHandle(proxy.env.DB);
    const r2 = createR2MediaStorageAdapter(proxy.env.MEDIA);

    const { cookie: ownerCookie, openId: ownerOpenId } = await registerAndGetCookie(
      "streamowner@example.com",
      "streamowner"
    );
    const { cookie: otherCookie } = await registerAndGetCookie(
      "otherviewer@example.com",
      "otherviewer"
    );

    const owner = (await getUserByOpenId(ownerOpenId, dbHandle))!;
    await createChannelForUser(owner.id, {
      handle: "streamownerch",
      displayName: "Stream Owner Channel",
    }).catch(() => {});

    // Put public + private media into R2
    await r2.put("videos/pub-vid-1.mp4", VALID_MP4_HEADER, "video/mp4");
    await r2.put("thumbnails/pub-thumb-1.png", VALID_PNG_BYTES, "image/png");
    await r2.put("avatars/pub-avatar-1.png", VALID_PNG_BYTES, "image/png");
    await r2.put("videos/priv-vid-1.mp4", VALID_MP4_HEADER, "video/mp4");
    await r2.put("thumbnails/priv-thumb-1.png", VALID_PNG_BYTES, "image/png");

    await recordPendingUpload(
      {
        storageKey: "videos/pub-vid-1.mp4",
        userId: owner.id,
        kind: "video",
        bucket: "videos",
        mimeType: "video/mp4",
        fileSizeBytes: VALID_MP4_HEADER.byteLength,
      },
      dbHandle
    );
    await recordPendingUpload(
      {
        storageKey: "thumbnails/pub-thumb-1.png",
        userId: owner.id,
        kind: "image",
        bucket: "thumbnails",
        mimeType: "image/png",
        fileSizeBytes: VALID_PNG_BYTES.byteLength,
      },
      dbHandle
    );

    const publicVideo = await createVideoWithClaimedUploads(
      {
        user: owner,
        categoryId: null,
        title: "Public R2 Video",
        visibility: "public",
        durationSeconds: 45,
        videoStorageKey: "videos/pub-vid-1.mp4",
        thumbnailStorageKey: "thumbnails/pub-thumb-1.png",
        verifiedMimeType: "video/mp4",
        verifiedFileSizeBytes: VALID_MP4_HEADER.byteLength,
      },
      dbHandle
    );

    await recordPendingUpload(
      {
        storageKey: "videos/priv-vid-1.mp4",
        userId: owner.id,
        kind: "video",
        bucket: "videos",
        mimeType: "video/mp4",
        fileSizeBytes: VALID_MP4_HEADER.byteLength,
      },
      dbHandle
    );
    await recordPendingUpload(
      {
        storageKey: "thumbnails/priv-thumb-1.png",
        userId: owner.id,
        kind: "image",
        bucket: "thumbnails",
        mimeType: "image/png",
        fileSizeBytes: VALID_PNG_BYTES.byteLength,
      },
      dbHandle
    );
    const privateVideo = await createVideoWithClaimedUploads(
      {
        user: owner,
        categoryId: null,
        title: "Private R2 Video",
        visibility: "private",
        durationSeconds: 30,
        videoStorageKey: "videos/priv-vid-1.mp4",
        thumbnailStorageKey: "thumbnails/priv-thumb-1.png",
        verifiedMimeType: "video/mp4",
        verifiedFileSizeBytes: VALID_MP4_HEADER.byteLength,
      },
      dbHandle
    );

    // 1. Public Range 206 streaming
    const rangeRes = await workerEntry.fetch(
      new Request(`https://mytube.example.com/api/media/video/${publicVideo.publicId}`, {
        headers: { Range: "bytes=0-15" },
      }),
      env
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Range")).toBe(`bytes 0-15/${VALID_MP4_HEADER.byteLength}`);
    expect(rangeRes.headers.get("Accept-Ranges")).toBe("bytes");
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(VALID_MP4_HEADER.subarray(0, 16));

    // 2. Invalid Range -> 416
    const badRangeRes = await workerEntry.fetch(
      new Request(`https://mytube.example.com/api/media/video/${publicVideo.publicId}`, {
        headers: { Range: "bytes=99999-100000" },
      }),
      env
    );
    expect(badRangeRes.status).toBe(416);

    // 3. Private video + thumbnail blocked for other users, allowed for owner
    const privAnonRes = await workerEntry.fetch(
      new Request(`https://mytube.example.com/api/media/video/${privateVideo.publicId}`, {
        headers: { Cookie: otherCookie },
      }),
      env
    );
    expect(privAnonRes.status).toBe(403);

    const privThumbAnon = await workerEntry.fetch(
      new Request(`https://mytube.example.com/api/media/thumbnail/${privateVideo.publicId}`, {
        headers: { Cookie: otherCookie },
      }),
      env
    );
    expect(privThumbAnon.status).toBe(403);

    const privOwnerRes = await workerEntry.fetch(
      new Request(`https://mytube.example.com/api/media/video/${privateVideo.publicId}`, {
        headers: { Cookie: ownerCookie },
      }),
      env
    );
    expect(privOwnerRes.status).toBe(200);
    expect(privOwnerRes.headers.get("Cache-Control")).toBe("private, no-store");

    // 4. Asset route rejects thumbnails/videos, allows avatars
    const blockedAssetThumb = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/asset/thumbnails/pub-thumb-1.png"),
      env
    );
    expect(blockedAssetThumb.status).toBe(404);

    const okAvatarRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/asset/avatars/pub-avatar-1.png"),
      env
    );
    expect(okAvatarRes.status).toBe(200);

    // 5. Captions served from D1 with visibility-aware Cache-Control
    await runWithDbHandle(dbHandle, async () => {
      await upsertCreatorTranscript(owner, {
        publicId: publicVideo.publicId,
        format: "vtt",
        content: "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nHello R2 captions\n",
      });
    });
    const captionsResOk = await workerEntry.fetch(
      new Request(`https://mytube.example.com/api/media/captions/${publicVideo.publicId}`),
      env
    );
    expect(captionsResOk.status).toBe(200);
    expect(captionsResOk.headers.get("Content-Type")).toContain("text/vtt");
    expect(await captionsResOk.text()).toContain("Hello R2 captions");

    const captionsResPriv = await workerEntry.fetch(
      new Request(`https://mytube.example.com/api/media/captions/${privateVideo.publicId}`),
      env
    );
    expect(captionsResPriv.status).toBe(403);

    // 6. Cron orphan cleanup deletes abandoned R2 objects & D1 rows
    await r2.put("videos/orphan-old-1.mp4", VALID_MP4_HEADER, "video/mp4");
    const oldCreatedAtMs = Date.now() - 48 * 60 * 60 * 1000;
    await dbHandle.raw.run(
      `INSERT INTO media_uploads (storageKey, userId, kind, bucket, mimeType, fileSizeBytes, createdAt)
       VALUES (?, ?, 'video', 'videos', 'video/mp4', ?, ?)`,
      ["videos/orphan-old-1.mp4", owner.id, VALID_MP4_HEADER.byteLength, oldCreatedAtMs]
    );
    await workerEntry.scheduled({ cron: "0 * * * *" }, env);
    expect(await r2.head("videos/orphan-old-1.mp4")).toBeNull();
  });

  it("enforces SigV4 code-point ordering, content-length signing, multipart validation/XML safety, and channel asset validation", async () => {
    // 1. Canonical query sorting follows ASCII code-point order ('X' = 88 < 'p' = 112 < 'u' = 117)
    const canonical = buildCanonicalQueryString([
      ["uploadId", "u+1/a"],
      ["X-Amz-Expires", "900"],
      ["partNumber", "2"],
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ]);
    expect(canonical).toBe(
      "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=900&partNumber=2&uploadId=u%2B1%2Fa"
    );

    // Independent AWS SigV4 reference check computed via node:crypto (RFC 3986 + code-point query sort)
    const putUrl = await presignR2Url({
      config: {
        endpointUrl: "https://acc123.r2.cloudflarestorage.com",
        bucketName: "mytube-media",
        accessKeyId: "AKIAEXAMPLE123",
        secretAccessKey: "secret-key-example-for-sigv4-signing",
        region: "auto",
      },
      method: "PUT",
      storageKey: "videos/sample.mp4",
      contentType: "video/mp4",
      contentLength: 1024,
      queryParams: { partNumber: "1", uploadId: "u+1/a" },
      expiresSeconds: 900,
      now: new Date("2026-12-26T00:00:00.000Z"),
    });
    const parsedPut = new URL(putUrl);

    const refCanonicalQuery = [
      "X-Amz-Algorithm=AWS4-HMAC-SHA256",
      `X-Amz-Credential=${encodeURIComponent("AKIAEXAMPLE123/20261226/auto/s3/aws4_request")}`,
      "X-Amz-Date=20261226T000000Z",
      "X-Amz-Expires=900",
      "X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost",
      "partNumber=1",
      "uploadId=u%2B1%2Fa",
    ].join("&");
    const refCanonicalReq = [
      "PUT",
      "/mytube-media/videos/sample.mp4",
      refCanonicalQuery,
      "content-length:1024\ncontent-type:video/mp4\nhost:acc123.r2.cloudflarestorage.com\n",
      "content-length;content-type;host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    const refSha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
    const refHmac = (k: crypto.BinaryLike, s: string) =>
      crypto.createHmac("sha256", k).update(s).digest();
    const refStringToSign = [
      "AWS4-HMAC-SHA256",
      "20261226T000000Z",
      "20261226/auto/s3/aws4_request",
      refSha256(refCanonicalReq),
    ].join("\n");
    const refKey = refHmac(
      refHmac(
        refHmac(refHmac("AWS4secret-key-example-for-sigv4-signing", "20261226"), "auto"),
        "s3"
      ),
      "aws4_request"
    );
    const expectedSig = crypto.createHmac("sha256", refKey).update(refStringToSign).digest("hex");

    expect(parsedPut.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(parsedPut.searchParams.get("X-Amz-Signature")).toBe(expectedSig);
    const rawKeys = Array.from(parsedPut.searchParams.keys());
    expect(rawKeys.indexOf("X-Amz-Algorithm")).toBeLessThan(rawKeys.indexOf("partNumber"));
    expect(rawKeys.indexOf("partNumber")).toBeLessThan(rawKeys.indexOf("uploadId"));

    // 2. Reject invalid multipart inputs & XML injection in completeR2MultipartUpload
    await expect(
      completeR2MultipartUpload({
        config: {
          endpointUrl: "https://acc123.r2.cloudflarestorage.com",
          bucketName: "mytube-media",
          accessKeyId: "AKIAEXAMPLE123",
          secretAccessKey: "secret",
          region: "auto",
        },
        storageKey: "videos/x.mp4",
        uploadId: "bad<uploadId>",
        parts: [{ partNumber: 1, etag: '"abc"' }],
      })
    ).rejects.toThrow(/uploadId/i);

    await expect(
      completeR2MultipartUpload({
        config: {
          endpointUrl: "https://acc123.r2.cloudflarestorage.com",
          bucketName: "mytube-media",
          accessKeyId: "AKIAEXAMPLE123",
          secretAccessKey: "secret",
          region: "auto",
        },
        storageKey: "videos/x.mp4",
        uploadId: "validUploadId123",
        parts: [{ partNumber: 1, etag: '"><Injected/>' }],
      })
    ).rejects.toThrow(/etag/i);

    // 3. Test multipart reservation binding + presigned PUT size-mismatch cleanup + channel claim validation
    const { cookie, openId } = await registerAndGetCookie(
      "multipartsec@example.com",
      "multipartsec"
    );
    const dbHandle = createD1DbHandle(proxy.env.DB);
    const owner = (await getUserByOpenId(openId, dbHandle))!;
    await createChannelForUser(owner.id, {
      handle: "multipartsecch",
      displayName: "Multipart Sec",
    }).catch(() => {});

    const presignEnv = baseEnv({
      R2_ACCOUNT_ID: "acc1234567890",
      R2_ACCESS_KEY_ID: "AKIAEXAMPLE123",
      R2_SECRET_ACCESS_KEY: "secret-key-example-for-sigv4-signing",
      R2_BUCKET_NAME: "mytube-media",
      MAX_VIDEO_UPLOAD_MB: "500",
    });

    // Presigned PUT size mismatch must fail /complete and delete R2 object
    const initSizeRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          kind: "image",
          bucket: "avatars",
          contentType: "image/png",
          fileSizeBytes: 512,
        }),
      }),
      presignEnv
    );
    expect(initSizeRes.status).toBe(200);
    const initSizeJson = (await initSizeRes.json()) as { storageKey: string };
    await proxy.env.MEDIA.put(initSizeJson.storageKey, VALID_PNG_BYTES); // only 24 bytes instead of 512!
    const mismatchComplete = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ storageKey: initSizeJson.storageKey }),
      }),
      presignEnv
    );
    expect(mismatchComplete.status).toBe(400);
    expect(await proxy.env.MEDIA.head(initSizeJson.storageKey)).toBeNull();

    // Unfinalized avatar upload cannot be claimed via channel.update even if R2 object exists
    const unfinInitRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/init", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          kind: "image",
          bucket: "avatars",
          contentType: "image/png",
          fileSizeBytes: VALID_PNG_BYTES.byteLength,
        }),
      }),
      presignEnv
    );
    expect(unfinInitRes.status).toBe(200);
    const unfinJson = (await unfinInitRes.json()) as { storageKey: string };
    await proxy.env.MEDIA.put(unfinJson.storageKey, VALID_PNG_BYTES);

    const claimUnfinalizedRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/channel.update", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(
          superjson.serialize({ avatarUrl: `/api/media/asset/${unfinJson.storageKey}` })
        ),
      }),
      presignEnv
    );
    expect(claimUnfinalizedRes.status).toBe(400);

    // Finalize then claim succeeds
    const finRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ storageKey: unfinJson.storageKey }),
      }),
      presignEnv
    );
    expect(finRes.status).toBe(201);

    // Double /complete is rejected with 409
    const doubleFinRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/media/upload/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ storageKey: unfinJson.storageKey }),
      }),
      presignEnv
    );
    expect(doubleFinRes.status).toBe(409);

    const claimValidRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/channel.update", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(
          superjson.serialize({ avatarUrl: `/api/media/asset/${unfinJson.storageKey}` })
        ),
      }),
      presignEnv
    );
    expect(claimValidRes.status).toBe(200);

    // Multipart upload binding checks (with mocked global fetch for S3 control calls)
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const targetUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (targetUrl.includes("r2.cloudflarestorage.com") && init?.method === "POST" && targetUrl.includes("uploads=")) {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><UploadId>srvUploadId_XYZ</UploadId></InitiateMultipartUploadResult>`,
          { status: 200 }
        );
      }
      if (targetUrl.includes("r2.cloudflarestorage.com") && init?.method === "POST" && targetUrl.includes("uploadId=srvUploadId_XYZ")) {
        return new Response(`<CompleteMultipartUploadResult/>`, { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const mpInitRes = await workerEntry.fetch(
        new Request("https://mytube.example.com/api/media/upload/init", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            kind: "video",
            bucket: "videos",
            contentType: "video/mp4",
            fileSizeBytes: 120 * 1024 * 1024, // 120 MB -> 8 parts of 16 MB
          }),
        }),
        presignEnv
      );
      expect(mpInitRes.status).toBe(200);
      const mpInit = (await mpInitRes.json()) as {
        mode: string;
        storageKey: string;
        uploadId: string;
        totalParts: number;
      };
      expect(mpInit.mode).toBe("r2-multipart");
      expect(mpInit.uploadId).toBe("srvUploadId_XYZ");
      expect(mpInit.totalParts).toBe(8);

      // Mismatched uploadId rejected
      const badPartUploadId = await workerEntry.fetch(
        new Request("https://mytube.example.com/api/media/upload/multipart/part", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            storageKey: mpInit.storageKey,
            uploadId: "forgedUploadId",
            partNumber: 1,
          }),
        }),
        presignEnv
      );
      expect(badPartUploadId.status).toBe(403);

      // Out-of-bounds partNumber rejected
      const badPartNum = await workerEntry.fetch(
        new Request("https://mytube.example.com/api/media/upload/multipart/part", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            storageKey: mpInit.storageKey,
            uploadId: "srvUploadId_XYZ",
            partNumber: 9,
          }),
        }),
        presignEnv
      );
      expect(badPartNum.status).toBe(400);

      // Valid part signs cleanly with code-point query order
      const okPartRes = await workerEntry.fetch(
        new Request("https://mytube.example.com/api/media/upload/multipart/part", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            storageKey: mpInit.storageKey,
            uploadId: "srvUploadId_XYZ",
            partNumber: 1,
          }),
        }),
        presignEnv
      );
      expect(okPartRes.status).toBe(200);
      const okPartJson = (await okPartRes.json()) as { uploadUrl: string };
      const partParsed = new URL(okPartJson.uploadUrl);
      const partKeys = Array.from(partParsed.searchParams.keys());
      expect(partKeys.indexOf("X-Amz-Expires")).toBeLessThan(partKeys.indexOf("partNumber"));

      // XML injection ETag rejected at /multipart/complete
      const badComplete = await workerEntry.fetch(
        new Request("https://mytube.example.com/api/media/upload/multipart/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            storageKey: mpInit.storageKey,
            uploadId: "srvUploadId_XYZ",
            parts: [{ partNumber: 1, etag: '"ok"</ETag><Injected>' }],
          }),
        }),
        presignEnv
      );
      expect(badComplete.status).toBe(400);

      // Valid /multipart/complete succeeds
      const okComplete = await workerEntry.fetch(
        new Request("https://mytube.example.com/api/media/upload/multipart/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({
            storageKey: mpInit.storageKey,
            uploadId: "srvUploadId_XYZ",
            parts: [{ partNumber: 1, etag: '"etag-part-1"' }],
          }),
        }),
        presignEnv
      );
      expect(okComplete.status).toBe(200);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
