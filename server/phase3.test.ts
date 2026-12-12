import { COOKIE_NAME } from "@shared/const";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./_core/index";
import { hashPassword, verifyPassword } from "./_core/localAuth";
import { clearRateLimits } from "./_core/rateLimit";
import { closeDb } from "./db";
import { resolveSafeStoragePath } from "./mediaStorage";

// Minimal valid ISO BMFF (MP4) header + payload for signature & Range tests
function makeSampleMp4(payloadText = "MYTUBE-MP4-STREAM-PAYLOAD-0123456789"): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14, // box size 20
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00, // minor version
    0x69, 0x73, 0x6f, 0x6d, // compatible brand
  ]);
  return Buffer.concat([header, Buffer.from(payloadText, "utf8")]);
}

// Minimal valid 1x1 PNG header + bytes
function makeSamplePng(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
}

function extractCookieValue(setCookieHeader: string | null): string {
  if (!setCookieHeader) return "";
  const match = new RegExp(`${COOKIE_NAME}=([^;]+)`).exec(setCookieHeader);
  return match?.[1] ?? "";
}

async function trpcCall(
  baseUrl: string,
  pathName: string,
  opts: { method?: "GET" | "POST"; input?: unknown; cookie?: string } = {}
) {
  const method = opts.method ?? "POST";
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = `${COOKIE_NAME}=${opts.cookie}`;

  let url = `${baseUrl}/api/trpc/${pathName}`;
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

describe("Phase 3: Auth, Channels, Media Upload, Range Streaming, & Video CRUD", () => {
  let tmpDir: string;
  let dbPath: string;
  let mediaDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phase3-"));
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

  it("hashes and verifies passwords with Node crypto scrypt", async () => {
    const hash = await hashPassword("StrongPass123!");
    expect(hash.startsWith("scrypt:")).toBe(true);
    expect(await verifyPassword("StrongPass123!", hash)).toBe(true);
    expect(await verifyPassword("WrongPass!", hash)).toBe(false);
  });

  it("blocks path traversal attempts in media storage keys", () => {
    expect(() => resolveSafeStoragePath("../secret.mp4", mediaDir)).toThrow();
    expect(() => resolveSafeStoragePath("videos/../../etc/passwd", mediaDir)).toThrow();
    expect(() => resolveSafeStoragePath("videos/test.exe", mediaDir)).toThrow();
    const valid = resolveSafeStoragePath("videos/abc_123.mp4", mediaDir);
    expect(valid.startsWith(path.resolve(mediaDir) + path.sep)).toBe(true);
  });

  it("supports registration, login, session persistence across DB reopen, and logout revocation", async () => {
    // 1. Register
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: {
        name: "Alice Creator",
        email: "alice@example.com",
        password: "Password123!",
        handle: "alice-studio",
      },
    });
    expect(reg.status).toBe(200);
    const cookie = extractCookieValue(reg.headers.get("set-cookie"));
    expect(cookie.startsWith("mts_")).toBe(true);
    expect(JSON.stringify(reg.body)).not.toContain("passwordHash");
    expect(reg.body.result.data.json.channel.handle).toBe("alice-studio");

    // 2. Duplicate email rejected
    const dup = await trpcCall(baseUrl, "auth.register", {
      input: {
        name: "Alice 2",
        email: "alice@example.com",
        password: "Password123!",
      },
    });
    expect(dup.status).toBe(409);

    // 3. Reopen SQLite DB to verify persistence
    closeDb();
    const meAfterReopen = await trpcCall(baseUrl, "auth.me", { method: "GET", cookie });
    expect(meAfterReopen.status).toBe(200);
    expect(meAfterReopen.body.result.data.json.email).toBe("alice@example.com");

    // 4. Logout revokes session
    const logout = await trpcCall(baseUrl, "auth.logout", { cookie });
    expect(logout.status).toBe(200);
    const meAfterLogout = await trpcCall(baseUrl, "auth.me", { method: "GET", cookie });
    expect(meAfterLogout.body.result.data.json).toBeNull();

    // 5. Wrong password fails, valid login succeeds
    const badLogin = await trpcCall(baseUrl, "auth.login", {
      input: { email: "alice@example.com", password: "WrongPassword!" },
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await trpcCall(baseUrl, "auth.login", {
      input: { email: "alice@example.com", password: "Password123!" },
    });
    expect(goodLogin.status).toBe(200);
    const newCookie = extractCookieValue(goodLogin.headers.get("set-cookie"));
    expect(newCookie.startsWith("mts_")).toBe(true);
  });

  it("enforces upload validation (auth, magic-byte MIME, and size limits)", async () => {
    // Unauthenticated upload rejected
    const unauth = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4" },
      body: makeSampleMp4(),
    });
    expect(unauth.status).toBe(401);

    // Register user
    const reg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Uploader", email: "uploader@example.com", password: "Password123!" },
    });
    const cookie = extractCookieValue(reg.headers.get("set-cookie"));

    // Spoofed text bytes claiming video/mp4 rejected
    const spoofed = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: {
        "Content-Type": "video/mp4",
        Cookie: `${COOKIE_NAME}=${cookie}`,
      },
      body: Buffer.from("not actually an mp4 video file"),
    });
    expect(spoofed.status).toBe(400);

    // Oversized upload rejected (MAX_VIDEO_UPLOAD_MB stubbed to 5 MB)
    vi.stubEnv("MAX_VIDEO_UPLOAD_MB", "1");
    const bigBuffer = Buffer.alloc(1024 * 1024 + 512, 0);
    makeSampleMp4().copy(bigBuffer, 0);
    const oversized = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: {
        "Content-Type": "video/mp4",
        Cookie: `${COOKIE_NAME}=${cookie}`,
      },
      body: bigBuffer,
    });
    expect(oversized.status).toBe(413);
  });

  it("handles full video CRUD, HTTP 206 Range streaming, and private/unlisted access control", async () => {
    // Create owner & second user
    const ownerReg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Owner", email: "owner@example.com", password: "Password123!", handle: "owner-ch" },
    });
    const ownerCookie = extractCookieValue(ownerReg.headers.get("set-cookie"));

    const otherReg = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Viewer", email: "viewer@example.com", password: "Password123!", handle: "viewer-ch" },
    });
    const otherCookie = extractCookieValue(otherReg.headers.get("set-cookie"));

    // Upload valid MP4 & PNG thumbnail
    const mp4Bytes = makeSampleMp4();
    const videoUpload = await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${ownerCookie}` },
      body: mp4Bytes,
    });
    expect(videoUpload.status).toBe(201);
    const uploadedVideo = (await videoUpload.json()) as any;
    expect(uploadedVideo.storageKey).toMatch(/^videos\/.+\.mp4$/);

    const thumbUpload = await fetch(`${baseUrl}/api/media/upload/image?bucket=thumbnails`, {
      method: "POST",
      headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${ownerCookie}` },
      body: makeSamplePng(),
    });
    expect(thumbUpload.status).toBe(201);
    const uploadedThumb = (await thumbUpload.json()) as any;

    // Create PRIVATE video
    const created = await trpcCall(baseUrl, "video.create", {
      cookie: ownerCookie,
      input: {
        title: "Private Lesson",
        description: "Only owner can see",
        visibility: "private",
        durationSeconds: 42,
        videoStorageKey: uploadedVideo.storageKey,
        thumbnailStorageKey: uploadedThumb.storageKey,
      },
    });
    expect(created.status).toBe(200);
    const publicId = created.body.result.data.json.publicId as string;

    // Private video hidden from public feed, anonymous getById, and non-owner stream
    const feedPrivate = await trpcCall(baseUrl, "video.listFeed", { method: "GET" });
    expect(feedPrivate.body.result.data.json).toHaveLength(0);

    const anonGet = await trpcCall(baseUrl, "video.getById", {
      method: "GET",
      input: { publicId },
    });
    expect(anonGet.status).toBe(403);

    const otherStream = await fetch(`${baseUrl}/api/media/video/${publicId}`, {
      headers: { Cookie: `${COOKIE_NAME}=${otherCookie}` },
    });
    expect(otherStream.status).toBe(403);

    // Owner CAN stream private video with HTTP 206 Partial Content
    const ownerRange = await fetch(`${baseUrl}/api/media/video/${publicId}`, {
      headers: {
        Cookie: `${COOKIE_NAME}=${ownerCookie}`,
        Range: "bytes=0-9",
      },
    });
    expect(ownerRange.status).toBe(206);
    expect(ownerRange.headers.get("accept-ranges")).toBe("bytes");
    expect(ownerRange.headers.get("content-range")).toBe(`bytes 0-9/${mp4Bytes.length}`);
    expect(ownerRange.headers.get("content-length")).toBe("10");
    const sliceBuf = Buffer.from(await ownerRange.arrayBuffer());
    expect(sliceBuf.equals(mp4Bytes.subarray(0, 10))).toBe(true);

    // Invalid range returns 416
    const badRange = await fetch(`${baseUrl}/api/media/video/${publicId}`, {
      headers: {
        Cookie: `${COOKIE_NAME}=${ownerCookie}`,
        Range: "bytes=999999-",
      },
    });
    expect(badRange.status).toBe(416);

    // Non-owner cannot update or delete
    const otherUpdate = await trpcCall(baseUrl, "video.update", {
      cookie: otherCookie,
      input: { publicId, title: "Hacked" },
    });
    expect(otherUpdate.status).toBe(403);

    // Owner updates to UNLISTED: accessible by link, hidden from feed
    await trpcCall(baseUrl, "video.update", {
      cookie: ownerCookie,
      input: { publicId, visibility: "unlisted", title: "Unlisted Lesson" },
    });
    const feedUnlisted = await trpcCall(baseUrl, "video.listFeed", { method: "GET" });
    expect(feedUnlisted.body.result.data.json).toHaveLength(0);
    const anonUnlisted = await trpcCall(baseUrl, "video.getById", {
      method: "GET",
      input: { publicId },
    });
    expect(anonUnlisted.status).toBe(200);
    expect(anonUnlisted.body.result.data.json.title).toBe("Unlisted Lesson");

    // Owner updates to PUBLIC: visible in feed & channel page
    await trpcCall(baseUrl, "video.update", {
      cookie: ownerCookie,
      input: { publicId, visibility: "public" },
    });
    const feedPublic = await trpcCall(baseUrl, "video.listFeed", { method: "GET" });
    expect(feedPublic.body.result.data.json).toHaveLength(1);

    const chPage = await trpcCall(baseUrl, "channel.byHandle", {
      method: "GET",
      input: { handle: "owner-ch" },
    });
    expect(chPage.status).toBe(200);
    expect(chPage.body.result.data.json.videos).toHaveLength(1);

    // Owner deletes video -> removes DB row and files from disk
    const storedVideoPath = resolveSafeStoragePath(uploadedVideo.storageKey, mediaDir);
    expect(fs.existsSync(storedVideoPath)).toBe(true);

    const del = await trpcCall(baseUrl, "video.delete", {
      cookie: ownerCookie,
      input: { publicId },
    });
    expect(del.status).toBe(200);
    expect(fs.existsSync(storedVideoPath)).toBe(false);
  });

  it("enforces channel ownership and handle uniqueness", async () => {
    const u1 = await trpcCall(baseUrl, "auth.register", {
      input: { name: "One", email: "one@example.com", password: "Password123!", handle: "alpha-ch" },
    });
    const c1 = extractCookieValue(u1.headers.get("set-cookie"));

    const u2 = await trpcCall(baseUrl, "auth.register", {
      input: { name: "Two", email: "two@example.com", password: "Password123!", handle: "beta-ch" },
    });
    const c2 = extractCookieValue(u2.headers.get("set-cookie"));

    // User 2 cannot steal User 1's handle
    const hijack = await trpcCall(baseUrl, "channel.update", {
      cookie: c2,
      input: { handle: "alpha-ch" },
    });
    expect(hijack.status).toBe(409);

    // User 1 can update own bio & displayName
    const okUpdate = await trpcCall(baseUrl, "channel.update", {
      cookie: c1,
      input: { displayName: "Alpha Studio", bio: "Science lessons" },
    });
    expect(okUpdate.status).toBe(200);
    expect(okUpdate.body.result.data.json.displayName).toBe("Alpha Studio");
  });

  it("rate-limits repeated failed login attempts", async () => {
    for (let i = 0; i < 25; i++) {
      const res = await trpcCall(baseUrl, "auth.login", {
        input: { email: "nobody@example.com", password: "WrongPassword123" },
      });
      expect(res.status).toBe(401);
    }
    const blocked = await trpcCall(baseUrl, "auth.login", {
      input: { email: "nobody@example.com", password: "WrongPassword123" },
    });
    expect(blocked.status).toBe(429);
  });
});
