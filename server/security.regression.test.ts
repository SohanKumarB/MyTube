import { COOKIE_NAME } from "@shared/const";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessions, videos } from "../drizzle/schema";
import { getSessionCookieOptions } from "./_core/cookies";
import { createApp } from "./_core/index";
import { hashPassword, pruneExpiredSessions, verifyPassword } from "./_core/localAuth";
import { clearRateLimits, getRateLimitBucketCount, pruneRateLimits } from "./_core/rateLimit";
import { closeDb, getDb, pruneAbandonedMediaUploads } from "./db";
import { cleanupStaleTempUploads, resolveSafeStoragePath } from "./mediaStorage";

function makeMp4(payload = "MP4-DATA-STREAM-12345"): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
  ]);
  return Buffer.concat([header, Buffer.from(payload, "utf8")]);
}

function makeWebm(): Buffer {
  return Buffer.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01,
  ]);
}

function makeOgg(): Buffer {
  return Buffer.from([
    0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

function makePng(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
}

function extractCookie(setCookie: string | null): string {
  if (!setCookie) return "";
  return new RegExp(`${COOKIE_NAME}=([^;]+)`).exec(setCookie)?.[1] ?? "";
}

async function trpcCall(
  baseUrl: string,
  proc: string,
  opts: {
    method?: "GET" | "POST";
    input?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
  } = {}
) {
  const method = opts.method ?? "POST";
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.Cookie = `${COOKIE_NAME}=${opts.cookie}`;

  let url = `${baseUrl}/api/trpc/${proc}`;
  let body: string | undefined;
  if (method === "GET") {
    if (opts.input !== undefined) {
      url += `?input=${encodeURIComponent(JSON.stringify({ json: opts.input }))}`;
    }
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ json: opts.input ?? null });
  }

  const res = await fetch(url, { method, headers, body });
  const json = (await res.json()) as any;
  return { status: res.status, headers: res.headers, body: json };
}

describe("Phase 3 Security Audit Regression Suite", () => {
  let tmpDir: string;
  let dbPath: string;
  let mediaDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-audit-"));
    dbPath = path.join(tmpDir, "mytube.db");
    mediaDir = path.join(tmpDir, "media");

    vi.stubEnv("DATABASE_URL", dbPath);
    vi.stubEnv("MEDIA_STORAGE_DIR", mediaDir);
    vi.stubEnv("MAX_VIDEO_UPLOAD_MB", "5");
    vi.stubEnv("MAX_IMAGE_UPLOAD_MB", "2");

    const app = await createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server!.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    closeDb();
    vi.unstubAllEnvs();
    clearRateLimits();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("ignores malicious client mimeType/fileSizeBytes and derives authoritative metadata from disk", async () => {
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Meta", email: "meta@example.com", password: "Password123!" },
    });
    const cookie = extractCookie(reg.headers.get("set-cookie"));

    const mp4 = makeMp4();
    const up = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: mp4,
    });
    const uploaded = (await up.json()) as { storageKey: string };

    // Attempt to inject malicious mimeType and fake fileSizeBytes
    const created = await trpcCall(baseUrl, "video.create", {
      cookie,
      input: {
        title: "Safe Video",
        visibility: "public",
        durationSeconds: 10,
        videoStorageKey: uploaded.storageKey,
        mimeType: "text/html",
        fileSizeBytes: 1,
      },
    });
    expect(created.status).toBe(200);
    const record = created.body.result.data.json;
    expect(record.mimeType).toBe("video/mp4");
    expect(record.fileSizeBytes).toBe(mp4.length);

    const streamRes = await fetch(`${baseUrl}/api/media/video/${record.publicId}`);
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toBe("video/mp4");
    expect(streamRes.headers.get("content-length")).toBe(String(mp4.length));
  });

  it("blocks rotating X-Forwarded-For spoofing on auth rate limits and prunes expired buckets", async () => {
    for (let i = 0; i < 25; i++) {
      const res = await trpcCall(baseUrl, "auth.login", {
        headers: { "X-Forwarded-For": `203.0.113.${i + 1}` },
        input: { email: "nope@example.com", password: "WrongPassword123" },
      });
      expect(res.status).toBe(401);
    }

    const blocked = await trpcCall(baseUrl, "auth.login", {
      headers: { "X-Forwarded-For": "198.51.100.99" },
      input: { email: "nope@example.com", password: "WrongPassword123" },
    });
    expect(blocked.status).toBe(429);

    // Prune future timestamp clears all buckets
    pruneRateLimits(Date.now() + 60 * 60 * 1000);
    expect(getRateLimitBucketCount()).toBe(0);
  });

  it("blocks public thumbnail asset access and enforces private/blocked/processing checks", async () => {
    const owner = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Owner", email: "own@example.com", password: "Password123!" },
    });
    const ownerCookie = extractCookie(owner.headers.get("set-cookie"));

    const other = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Other", email: "oth@example.com", password: "Password123!" },
    });
    const otherCookie = extractCookie(other.headers.get("set-cookie"));

    const upVid = await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${ownerCookie}` },
        body: makeMp4(),
      })
    ).json() as { storageKey: string };

    const upThumbRes = await fetch(`${baseUrl}/api/media/upload/image?bucket=thumbnails`, {
      method: "POST",
      headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${ownerCookie}` },
      body: makePng(),
    });
    const upThumb = (await upThumbRes.json()) as { storageKey: string; url?: string };
    expect(upThumb.url).toBeUndefined();

    // Generic /api/media/asset/thumbnails/* must return 404
    const filename = upThumb.storageKey.split("/")[1];
    const assetLeak = await fetch(`${baseUrl}/api/media/asset/thumbnails/${filename}`);
    expect(assetLeak.status).toBe(404);

    // Private video + thumbnail
    const created = await trpcCall(baseUrl, "video.create", {
      cookie: ownerCookie,
      input: {
        title: "Private Vid",
        visibility: "private",
        durationSeconds: 5,
        videoStorageKey: upVid.storageKey,
        thumbnailStorageKey: upThumb.storageKey,
      },
    });
    const publicId = created.body.result.data.json.publicId as string;

    expect((await fetch(`${baseUrl}/api/media/thumbnail/${publicId}`)).status).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/media/thumbnail/${publicId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${otherCookie}` },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/media/thumbnail/${publicId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${ownerCookie}` },
        })
      ).status
    ).toBe(200);

    // Make public, then set status to "blocked" and "processing"
    await trpcCall(baseUrl, "video.update", {
      cookie: ownerCookie,
      input: { publicId, visibility: "public" },
    });
    const db = await getDb();
    await db.update(videos).set({ status: "blocked" }).where(eq(videos.publicId, publicId));

    expect((await fetch(`${baseUrl}/api/media/video/${publicId}`)).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/media/thumbnail/${publicId}`)).status).toBe(403);
    // Stage C4 policy: a moderation-blocked video must not be playable by its owner either.
    expect(
      (
        await fetch(`${baseUrl}/api/media/video/${publicId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${ownerCookie}` },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/media/thumbnail/${publicId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${ownerCookie}` },
        })
      ).status
    ).toBe(403);

    await db.update(videos).set({ status: "processing" }).where(eq(videos.publicId, publicId));
    expect(
      (
        await fetch(`${baseUrl}/api/media/video/${publicId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${otherCookie}` },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/media/video/${publicId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${ownerCookie}` },
        })
      ).status
    ).toBe(200);
  });

  it("prevents cross-user upload claims and duplicate claims, and cleans up replaced/abandoned media", async () => {
    const u1 = await trpcCall(baseUrl, "auth.register", {
      input: { name: "U1", email: "u1@example.com", password: "Password123!" },
    });
    const c1 = extractCookie(u1.headers.get("set-cookie"));

    const u2 = await trpcCall(baseUrl, "auth.register", {
      input: { name: "U2", email: "u2@example.com", password: "Password123!" },
    });
    const c2 = extractCookie(u2.headers.get("set-cookie"));

    const u1Vid = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${c1}` },
        body: makeMp4(),
      })
    ).json()) as { storageKey: string };

    // User 2 cannot claim User 1's upload key
    const crossClaim = await trpcCall(baseUrl, "video.create", {
      cookie: c2,
      input: {
        title: "Stolen",
        visibility: "public",
        durationSeconds: 10,
        videoStorageKey: u1Vid.storageKey,
      },
    });
    expect(crossClaim.status).toBe(403);

    // User 1 claims it once -> succeeds
    const firstClaim = await trpcCall(baseUrl, "video.create", {
      cookie: c1,
      input: {
        title: "Original",
        visibility: "public",
        durationSeconds: 10,
        videoStorageKey: u1Vid.storageKey,
      },
    });
    expect(firstClaim.status).toBe(200);

    // Duplicate claim of same key -> 409 CONFLICT
    const dupClaim = await trpcCall(baseUrl, "video.create", {
      cookie: c1,
      input: {
        title: "Duplicate",
        visibility: "public",
        durationSeconds: 10,
        videoStorageKey: u1Vid.storageKey,
      },
    });
    expect(dupClaim.status).toBe(409);

    // Avatar replacement deletes old avatar file & preserves new public avatar
    const av1 = (await (
      await fetch(`${baseUrl}/api/media/upload/image?bucket=avatars`, {
        method: "POST",
        headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${c1}` },
        body: makePng(),
      })
    ).json()) as { storageKey: string; url: string };

    await trpcCall(baseUrl, "channel.update", { cookie: c1, input: { avatarUrl: av1.url } });
    expect(fs.existsSync(resolveSafeStoragePath(av1.storageKey, mediaDir))).toBe(true);
    expect((await fetch(`${baseUrl}${av1.url}`)).status).toBe(200);

    const av2 = (await (
      await fetch(`${baseUrl}/api/media/upload/image?bucket=avatars`, {
        method: "POST",
        headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${c1}` },
        body: makePng(),
      })
    ).json()) as { storageKey: string; url: string };

    await trpcCall(baseUrl, "channel.update", { cookie: c1, input: { avatarUrl: av2.url } });
    expect(fs.existsSync(resolveSafeStoragePath(av1.storageKey, mediaDir))).toBe(false);
    expect(fs.existsSync(resolveSafeStoragePath(av2.storageKey, mediaDir))).toBe(true);

    // Stale temp & abandoned upload cleanup
    const stalePart = path.join(mediaDir, "tmp", "upload-stale.part");
    fs.writeFileSync(stalePart, "partial");
    const past = new Date(Date.now() - 5000);
    fs.utimesSync(stalePart, past, past);
    expect(await cleanupStaleTempUploads(1000, mediaDir)).toBe(1);
    expect(fs.existsSync(stalePart)).toBe(false);

    const orphanUp = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${c2}` },
        body: makeMp4(),
      })
    ).json()) as { storageKey: string };
    expect(fs.existsSync(resolveSafeStoragePath(orphanUp.storageKey, mediaDir))).toBe(true);
    expect(await pruneAbandonedMediaUploads(-1000)).toBe(1);
    expect(fs.existsSync(resolveSafeStoragePath(orphanUp.storageKey, mediaDir))).toBe(false);
  });

  it("prunes expired sessions while keeping active sessions", async () => {
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Sess", email: "sess@example.com", password: "Password123!" },
    });
    const activeCookie = extractCookie(reg.headers.get("set-cookie"));
    const userId = reg.body.result.data.json.user.id as number;

    const db = await getDb();
    await db.insert(sessions).values({
      tokenHash: "expired-hash-test",
      userId,
      expiresAt: new Date(Date.now() - 10_000),
      createdAt: new Date(Date.now() - 20_000),
    });

    const pruned = await pruneExpiredSessions();
    expect(pruned).toBe(1);

    const stillActive = await trpcCall(baseUrl, "auth.me", { method: "GET", cookie: activeCookie });
    expect(stillActive.body.result.data.json.email).toBe("sess@example.com");
  });

  it("handles concurrent duplicate registrations with 409 conflict instead of 500", async () => {
    const [r1, r2] = await Promise.all([
      trpcCall(baseUrl, "auth.register", {
        input: { name: "Race1", email: "race@example.com", password: "Password123!", handle: "race-ch" },
      }),
      trpcCall(baseUrl, "auth.register", {
        input: { name: "Race2", email: "race@example.com", password: "Password123!", handle: "race-ch2" },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it("verifies async scrypt password hashing compatibility", async () => {
    const hashed = await hashPassword("AsyncSecret99!");
    expect(hashed).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(await verifyPassword("AsyncSecret99!", hashed)).toBe(true);
    expect(await verifyPassword("WrongSecret99!", hashed)).toBe(false);
  });

  it("accepts WebM and Ogg uploads with application/octet-stream fallback", async () => {
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Codec", email: "codec@example.com", password: "Password123!" },
    });
    const cookie = extractCookie(reg.headers.get("set-cookie"));

    const webmRes = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makeWebm(),
    });
    expect(webmRes.status).toBe(201);
    expect(((await webmRes.json()) as any).mimeType).toBe("video/webm");

    const oggRes = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makeOgg(),
    });
    expect(oggRes.status).toBe(201);
    expect(((await oggRes.json()) as any).mimeType).toBe("video/ogg");
  });

  it("escapes % and _ wildcards in video search and throttles repeated view increments", async () => {
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "SearchUser", email: "search@example.com", password: "Password123!" },
    });
    const cookie = extractCookie(reg.headers.get("set-cookie"));

    const up1 = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
        body: makeMp4(),
      })
    ).json()) as { storageKey: string };

    const up2 = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
        body: makeMp4(),
      })
    ).json()) as { storageKey: string };

    const v1 = await trpcCall(baseUrl, "video.create", {
      cookie,
      input: {
        title: "Normal Lesson",
        visibility: "public",
        durationSeconds: 10,
        videoStorageKey: up1.storageKey,
      },
    });
    const v2 = await trpcCall(baseUrl, "video.create", {
      cookie,
      input: {
        title: "100% Complete_Guide",
        visibility: "public",
        durationSeconds: 10,
        videoStorageKey: up2.storageKey,
      },
    });
    const v1Id = v1.body.result.data.json.publicId as string;
    expect(v2.status).toBe(200);

    // Search "%" should match ONLY "100% Complete_Guide"
    const pctSearch = await trpcCall(baseUrl, "video.listFeed", {
      method: "GET",
      input: { search: "%" },
    });
    expect(pctSearch.body.result.data.json.map((v: any) => v.title)).toEqual(["100% Complete_Guide"]);

    // Search "_" should match ONLY "100% Complete_Guide"
    const underSearch = await trpcCall(baseUrl, "video.listFeed", {
      method: "GET",
      input: { search: "_" },
    });
    expect(underSearch.body.result.data.json.map((v: any) => v.title)).toEqual(["100% Complete_Guide"]);

    // View throttling: first increments, second immediate call is throttled
    const view1 = await trpcCall(baseUrl, "video.incrementView", { input: { publicId: v1Id } });
    expect(view1.body.result.data.json).toEqual({ viewsCount: 1, counted: true });

    const view2 = await trpcCall(baseUrl, "video.incrementView", { input: { publicId: v1Id } });
    expect(view2.body.result.data.json).toEqual({ viewsCount: 1, counted: false });
  });

  it("never downgrades Secure cookie flag in production based on Host header", () => {
    vi.stubEnv("NODE_ENV", "production");
    const opts = getSessionCookieOptions({
      protocol: "http",
      headers: { host: "localhost:3000" },
    } as never);
    expect(opts).toMatchObject({ secure: true, sameSite: "none", httpOnly: true });
  });
});
