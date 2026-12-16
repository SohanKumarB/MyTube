import { COOKIE_NAME } from "@shared/const";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moderationAuditLogs, users, videoReports, videos } from "../drizzle/schema";
import { createApp } from "./_core/index";
import { clearRateLimits } from "./_core/rateLimit";
import { closeDb, getDb, getSqliteClient, initializeDatabase } from "./db";

function makeSampleMp4(payload = "MODERATION-MP4-DATA"): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
  ]);
  return Buffer.concat([header, Buffer.from(payload, "utf8")]);
}

function makeSamplePng(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47,
    0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00,
    0x00, 0x1f, 0x15, 0xc4,
    0x89,
  ]);
}

function extractCookie(setCookie: string | null): string {
  if (!setCookie) return "";
  return new RegExp(`${COOKIE_NAME}=([^;]+)`).exec(setCookie)?.[1] ?? "";
}

async function trpcCall(
  baseUrl: string,
  proc: string,
  opts: { method?: "GET" | "POST"; input?: unknown; cookie?: string } = {}
) {
  const method = opts.method ?? "POST";
  const headers: Record<string, string> = {};
  if (opts.cookie) {
    headers.Cookie = `${COOKIE_NAME}=${opts.cookie}`;
  }

  let url = `${baseUrl}/api/trpc/${proc}`;
  let body: string | undefined;

  if (method === "GET") {
    if (opts.input !== undefined) {
      url += `?input=${encodeURIComponent(JSON.stringify({ json: opts.input }))}`;
    }
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ json: opts.input ?? {} });
  }

  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

async function registerUser(
  baseUrl: string,
  opts: { name: string; email: string; handle: string; role?: "user" | "admin" }
) {
  const reg = await trpcCall(baseUrl, "auth.register", {
    input: {
      name: opts.name,
      email: opts.email,
      password: "Password123!",
      handle: opts.handle,
    },
  });
  const cookie = extractCookie(reg.headers.get("set-cookie"));
  const userId = reg.body.result.data.json.user.id as number;

  if (opts.role === "admin") {
    const db = await getDb();
    await db.update(users).set({ role: "admin" }).where(eq(users.id, userId));
  }

  return { cookie, userId };
}

async function uploadAndCreateVideo(
  baseUrl: string,
  cookie: string,
  opts: {
    title: string;
    visibility?: "public" | "unlisted" | "private";
    withThumbnail?: boolean;
  }
): Promise<string> {
  const up = (await (
    await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makeSampleMp4(),
    })
  ).json()) as { storageKey: string };

  let thumbnailStorageKey: string | undefined;
  if (opts.withThumbnail) {
    const thumbUp = (await (
      await fetch(`${baseUrl}/api/media/upload/image?bucket=thumbnails`, {
        method: "POST",
        headers: { "Content-Type": "image/png", Cookie: `${COOKIE_NAME}=${cookie}` },
        body: makeSamplePng(),
      })
    ).json()) as { storageKey: string };
    thumbnailStorageKey = thumbUp.storageKey;
  }

  const vid = await trpcCall(baseUrl, "video.create", {
    cookie,
    input: {
      title: opts.title,
      visibility: opts.visibility ?? "public",
      durationSeconds: 120,
      videoStorageKey: up.storageKey,
      thumbnailStorageKey,
    },
  });
  return vid.body.result.data.json.publicId as string;
}

describe("Phase 4 Stage C4: Moderator Dashboard & Explicit Content Moderation", () => {
  let tmpDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phase4c4-"));
    vi.stubEnv("DATABASE_URL", path.join(tmpDir, "mytube.db"));
    vi.stubEnv("MEDIA_STORAGE_DIR", path.join(tmpDir, "media"));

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

  it("enforces adminProcedure authorization across all admin endpoints and strips private PII", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Auth Creator",
      email: "c4-auth-creator@example.com",
      handle: "c4-auth-creator",
    });
    const viewer = await registerUser(baseUrl, {
      name: "Auth Viewer",
      email: "c4-auth-viewer@example.com",
      handle: "c4-auth-viewer",
    });
    const admin = await registerUser(baseUrl, {
      name: "Auth Admin",
      email: "c4-auth-admin@example.com",
      handle: "c4-auth-admin",
      role: "admin",
    });

    const videoId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Admin Auth Target",
    });
    await trpcCall(baseUrl, "report.submit", {
      cookie: viewer.cookie,
      input: { videoPublicId: videoId, category: "spam_misleading", description: "Spam link" },
    });

    const adminEndpoints: Array<[string, "GET" | "POST", unknown]> = [
      ["admin.getModerationOverview", "GET", undefined],
      ["admin.searchReports", "GET", {}],
      ["admin.getVideoModerationTarget", "GET", { videoPublicId: videoId }],
      ["admin.getVideoModerationHistory", "GET", { videoPublicId: videoId }],
      ["admin.blockVideo", "POST", { videoPublicId: videoId, reason: "Policy violation" }],
      ["admin.restoreVideo", "POST", { videoPublicId: videoId, reason: "Appeal approved" }],
      [
        "admin.setVideoVisibility",
        "POST",
        { videoPublicId: videoId, visibility: "private", reason: "Restrict visibility" },
      ],
    ];

    for (const [proc, method, input] of adminEndpoints) {
      const unauth = await trpcCall(baseUrl, proc, { method, input });
      expect(unauth.status).toBe(403);

      const nonAdmin = await trpcCall(baseUrl, proc, { method, cookie: viewer.cookie, input });
      expect(nonAdmin.status).toBe(403);
    }

    // Admin read endpoints succeed and omit sensitive emails/hashes/tokens
    const overview = await trpcCall(baseUrl, "admin.getModerationOverview", {
      method: "GET",
      cookie: admin.cookie,
    });
    expect(overview.status).toBe(200);

    const target = await trpcCall(baseUrl, "admin.getVideoModerationTarget", {
      method: "GET",
      cookie: admin.cookie,
      input: { videoPublicId: videoId },
    });
    expect(target.status).toBe(200);

    const search = await trpcCall(baseUrl, "admin.searchReports", {
      method: "GET",
      cookie: admin.cookie,
      input: {},
    });
    expect(search.status).toBe(200);

    const serialized = JSON.stringify([overview.body, target.body, search.body]);
    expect(serialized).not.toContain("c4-auth-creator@example.com");
    expect(serialized).not.toContain("c4-auth-viewer@example.com");
    expect(serialized).not.toContain("c4-auth-admin@example.com");
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain("openId");
  });

  it("computes real overview counts, escapes LIKE wildcards in searchReports, and paginates stably", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Search Creator",
      email: "c4-search-creator@example.com",
      handle: "c4-search-creator",
    });
    const reporter = await registerUser(baseUrl, {
      name: "Search Reporter",
      email: "c4-search-rep@example.com",
      handle: "c4-search-rep",
    });
    const admin = await registerUser(baseUrl, {
      name: "Search Admin",
      email: "c4-search-admin@example.com",
      handle: "c4-search-admin",
      role: "admin",
    });

    const vPercent = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "100% Real Discount_Offer",
    });
    const vNormal1 = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Regular Cooking Lesson",
    });
    const vNormal2 = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Third Topic Guide",
    });
    const vBlocked = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Blocked Candidate",
    });

    const r1 = (
      await trpcCall(baseUrl, "report.submit", {
        cookie: reporter.cookie,
        input: { videoPublicId: vPercent, category: "spam_misleading" },
      })
    ).body.result.data.json.publicId as string;

    const r2 = (
      await trpcCall(baseUrl, "report.submit", {
        cookie: reporter.cookie,
        input: { videoPublicId: vNormal1, category: "copyright" },
      })
    ).body.result.data.json.publicId as string;

    const r3 = (
      await trpcCall(baseUrl, "report.submit", {
        cookie: reporter.cookie,
        input: { videoPublicId: vNormal2, category: "inappropriate" },
      })
    ).body.result.data.json.publicId as string;

    // Move r2 -> reviewing -> resolved; r3 -> reviewing
    await trpcCall(baseUrl, "report.adminClaim", {
      cookie: admin.cookie,
      input: { reportPublicId: r2 },
    });
    await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: admin.cookie,
      input: { reportPublicId: r2, status: "resolved", resolutionNote: "Resolved report 2" },
    });
    await trpcCall(baseUrl, "report.adminClaim", {
      cookie: admin.cookie,
      input: { reportPublicId: r3 },
    });
    await trpcCall(baseUrl, "admin.blockVideo", {
      cookie: admin.cookie,
      input: { videoPublicId: vBlocked, reason: "Direct moderation block" },
    });

    const overview = await trpcCall(baseUrl, "admin.getModerationOverview", {
      method: "GET",
      cookie: admin.cookie,
    });
    expect(overview.status).toBe(200);
    expect(overview.body.result.data.json.counts).toEqual({
      pending: 1,
      reviewing: 1,
      resolved: 1,
      dismissed: 0,
      blockedVideos: 1,
    });
    expect(overview.body.result.data.json.recentActivity.length).toBeGreaterThanOrEqual(6);

    // Escaped wildcard search (`100%` and `_Offer`) must match ONLY vPercent, not all rows
    const percentSearch = await trpcCall(baseUrl, "admin.searchReports", {
      method: "GET",
      cookie: admin.cookie,
      input: { search: "100%" },
    });
    expect(percentSearch.status).toBe(200);
    expect(percentSearch.body.result.data.json.items).toHaveLength(1);
    expect(percentSearch.body.result.data.json.items[0].publicId).toBe(r1);

    const underscoreSearch = await trpcCall(baseUrl, "admin.searchReports", {
      method: "GET",
      cookie: admin.cookie,
      input: { search: "_Offer" },
    });
    expect(underscoreSearch.status).toBe(200);
    expect(underscoreSearch.body.result.data.json.items).toHaveLength(1);
    expect(underscoreSearch.body.result.data.json.items[0].videoPublicId).toBe(vPercent);

    // Status + category filters + pagination
    const page1 = await trpcCall(baseUrl, "admin.searchReports", {
      method: "GET",
      cookie: admin.cookie,
      input: { limit: 2, offset: 0 },
    });
    expect(page1.body.result.data.json.items).toHaveLength(2);
    expect(page1.body.result.data.json.hasMore).toBe(true);
    expect(page1.body.result.data.json.nextOffset).toBe(2);

    const page2 = await trpcCall(baseUrl, "admin.searchReports", {
      method: "GET",
      cookie: admin.cookie,
      input: { limit: 2, offset: 2 },
    });
    expect(page2.body.result.data.json.items).toHaveLength(1);
    expect(page2.body.result.data.json.hasMore).toBe(false);
    expect(page2.body.result.data.json.nextOffset).toBeNull();
  });

  it("hardens blocked videos against owner/admin/public playback, edits, and feeds, and enforces concurrent block safety", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Block Creator",
      email: "c4-block-creator@example.com",
      handle: "c4-block-creator",
    });
    const viewer = await registerUser(baseUrl, {
      name: "Block Viewer",
      email: "c4-block-viewer@example.com",
      handle: "c4-block-viewer",
    });
    const admin1 = await registerUser(baseUrl, {
      name: "Block Admin 1",
      email: "c4-block-admin1@example.com",
      handle: "c4-block-admin1",
      role: "admin",
    });
    const admin2 = await registerUser(baseUrl, {
      name: "Block Admin 2",
      email: "c4-block-admin2@example.com",
      handle: "c4-block-admin2",
      role: "admin",
    });

    const videoId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Blockable Public Video",
      visibility: "public",
      withThumbnail: true,
    });

    // Reason length validation (< 3 chars rejected)
    const badReason = await trpcCall(baseUrl, "admin.blockVideo", {
      cookie: admin1.cookie,
      input: { videoPublicId: videoId, reason: "  no " },
    });
    expect(badReason.status).toBe(400);

    // Report alone never blocks the video; concurrent blockVideo -> 1 wins, 1 conflicts
    const [b1, b2] = await Promise.all([
      trpcCall(baseUrl, "admin.blockVideo", {
        cookie: admin1.cookie,
        input: { videoPublicId: videoId, reason: "Verified spam policy violation." },
      }),
      trpcCall(baseUrl, "admin.blockVideo", {
        cookie: admin2.cookie,
        input: { videoPublicId: videoId, reason: "Concurrent duplicate block." },
      }),
    ]);
    expect([b1.status, b2.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const winnerAdmin = b1.status === 200 ? admin1 : admin2;

    // Duplicate sequential block fails with 409 CONFLICT
    const dupBlock = await trpcCall(baseUrl, "admin.blockVideo", {
      cookie: winnerAdmin.cookie,
      input: { videoPublicId: videoId, reason: "Already blocked check" },
    });
    expect(dupBlock.status).toBe(409);

    // Owner, Admin, Viewer, and Public ALL receive 403 on video stream, thumbnail stream, and getById
    for (const cookie of [undefined, viewer.cookie, creator.cookie, admin1.cookie]) {
      const headers = cookie ? { Cookie: `${COOKIE_NAME}=${cookie}` } : undefined;
      expect((await fetch(`${baseUrl}/api/media/video/${videoId}`, { headers })).status).toBe(403);
      expect((await fetch(`${baseUrl}/api/media/thumbnail/${videoId}`, { headers })).status).toBe(
        403
      );

      const getRes = await trpcCall(baseUrl, "video.getById", {
        method: "GET",
        cookie,
        input: { publicId: videoId },
      });
      expect(getRes.status).toBe(403);

      const incRes = await trpcCall(baseUrl, "video.incrementView", {
        cookie,
        input: { publicId: videoId },
      });
      expect(incRes.status).toBe(403);
    }

    // Social engagement & comments reject blocked videos even for owner/admin
    expect(
      (
        await trpcCall(baseUrl, "engagement.likeVideo", {
          cookie: creator.cookie,
          input: { publicId: videoId },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await trpcCall(baseUrl, "comment.create", {
          cookie: admin1.cookie,
          input: { publicId: videoId, body: "Cannot comment on blocked" },
        })
      ).status
    ).toBe(403);

    // Public feed excludes blocked video
    const feedRes = await trpcCall(baseUrl, "video.listFeed", { method: "GET", input: {} });
    expect(feedRes.status).toBe(200);
    expect(feedRes.body.result.data.json.some((v: any) => v.publicId === videoId)).toBe(false);

    // Owner cannot bypass blocking by editing title or visibility via video.update
    const editBlocked = await trpcCall(baseUrl, "video.update", {
      cookie: creator.cookie,
      input: { publicId: videoId, title: "Bypassed Title", visibility: "unlisted" },
    });
    expect(editBlocked.status).toBe(403);

    // Verify visibility remained public and only 1 video_blocked audit row exists
    const history = await trpcCall(baseUrl, "admin.getVideoModerationHistory", {
      method: "GET",
      cookie: admin1.cookie,
      input: { videoPublicId: videoId },
    });
    expect(history.status).toBe(200);
    const items = history.body.result.data.json;
    expect(items).toHaveLength(1);
    expect(items[0].action).toBe("video_blocked");
    expect(items[0].actor.userId).toBe(winnerAdmin.userId);
    expect(items[0].fromStatus).toBe("ready");
    expect(items[0].toStatus).toBe("blocked");
  });

  it("restores blocked videos preserving exact visibility, supports setVideoVisibility without unblocking, and forbids restoring processing videos", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Restore Creator",
      email: "c4-restore-creator@example.com",
      handle: "c4-restore-creator",
    });
    const viewer = await registerUser(baseUrl, {
      name: "Restore Viewer",
      email: "c4-restore-viewer@example.com",
      handle: "c4-restore-viewer",
    });
    const admin = await registerUser(baseUrl, {
      name: "Restore Admin",
      email: "c4-restore-admin@example.com",
      handle: "c4-restore-admin",
      role: "admin",
    });

    const privId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Private Video",
      visibility: "private",
    });
    const unlistedId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Unlisted Video",
      visibility: "unlisted",
    });
    const pubId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Public Video",
      visibility: "public",
    });

    const db = await getDb();
    await db.insert(videos).values({
      publicId: "proc-c4-vid",
      userId: creator.userId,
      title: "Processing Video",
      videoUrl: "/api/media/video/proc-c4-vid",
      visibility: "public",
      status: "processing",
      durationSeconds: 60,
    });

    // Cannot restore processing or ready videos
    expect(
      (
        await trpcCall(baseUrl, "admin.restoreVideo", {
          cookie: admin.cookie,
          input: { videoPublicId: "proc-c4-vid", reason: "Attempt restore processing" },
        })
      ).status
    ).toBe(409);
    expect(
      (
        await trpcCall(baseUrl, "admin.restoreVideo", {
          cookie: admin.cookie,
          input: { videoPublicId: pubId, reason: "Attempt restore already ready" },
        })
      ).status
    ).toBe(409);

    // Block private, unlisted, and public videos
    for (const id of [privId, unlistedId, pubId]) {
      expect(
        (
          await trpcCall(baseUrl, "admin.blockVideo", {
            cookie: admin.cookie,
            input: { videoPublicId: id, reason: "Temporary review block" },
          })
        ).status
      ).toBe(200);
    }

    // Changing visibility of a blocked video does NOT unblock it
    const visChangeWhileBlocked = await trpcCall(baseUrl, "admin.setVideoVisibility", {
      cookie: admin.cookie,
      input: {
        videoPublicId: pubId,
        visibility: "unlisted",
        reason: "Move to unlisted while remaining blocked",
      },
    });
    expect(visChangeWhileBlocked.status).toBe(200);
    expect(visChangeWhileBlocked.body.result.data.json.status).toBe("blocked");
    expect(visChangeWhileBlocked.body.result.data.json.visibility).toBe("unlisted");
    expect((await fetch(`${baseUrl}/api/media/video/${pubId}`)).status).toBe(403);

    // Concurrent restoreVideo on privId -> 1 wins, 1 conflicts; private visibility strictly preserved!
    const [rest1, rest2] = await Promise.all([
      trpcCall(baseUrl, "admin.restoreVideo", {
        cookie: admin.cookie,
        input: { videoPublicId: privId, reason: "Cleared review on private video" },
      }),
      trpcCall(baseUrl, "admin.restoreVideo", {
        cookie: admin.cookie,
        input: { videoPublicId: privId, reason: "Concurrent restore" },
      }),
    ]);
    expect([rest1.status, rest2.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const restoredPriv = rest1.status === 200 ? rest1 : rest2;
    expect(restoredPriv.body.result.data.json.visibility).toBe("private");
    expect(restoredPriv.body.result.data.json.status).toBe("ready");

    // Non-owner still cannot view restored private video, while owner CAN
    expect(
      (
        await fetch(`${baseUrl}/api/media/video/${privId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${viewer.cookie}` },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/media/video/${privId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${creator.cookie}` },
        })
      ).status
    ).toBe(200);

    // Restore unlistedId -> remains unlisted
    const restoredUnlisted = await trpcCall(baseUrl, "admin.restoreVideo", {
      cookie: admin.cookie,
      input: { videoPublicId: unlistedId, reason: "Cleared review on unlisted" },
    });
    expect(restoredUnlisted.status).toBe(200);
    expect(restoredUnlisted.body.result.data.json.visibility).toBe("unlisted");

    // Set pubId back to public, then restore -> becomes ready + public
    const noOpVis = await trpcCall(baseUrl, "admin.setVideoVisibility", {
      cookie: admin.cookie,
      input: { videoPublicId: pubId, visibility: "unlisted", reason: "Same visibility check" },
    });
    expect(noOpVis.status).toBe(409);

    const setPubVis = await trpcCall(baseUrl, "admin.setVideoVisibility", {
      cookie: admin.cookie,
      input: { videoPublicId: pubId, visibility: "public", reason: "Restore public visibility" },
    });
    expect(setPubVis.status).toBe(200);
    const restoredPub = await trpcCall(baseUrl, "admin.restoreVideo", {
      cookie: admin.cookie,
      input: { videoPublicId: pubId, reason: "Appeal granted" },
    });
    expect(restoredPub.status).toBe(200);
    expect(restoredPub.body.result.data.json.visibility).toBe("public");
    expect((await fetch(`${baseUrl}/api/media/video/${pubId}`)).status).toBe(200);

    // Verify chronological visibility/block/restore history on pubId
    const pubHist = await trpcCall(baseUrl, "admin.getVideoModerationHistory", {
      method: "GET",
      cookie: admin.cookie,
      input: { videoPublicId: pubId },
    });
    expect(pubHist.status).toBe(200);
    expect(pubHist.body.result.data.json.map((h: any) => h.action)).toEqual([
      "video_blocked",
      "video_visibility_changed",
      "video_visibility_changed",
      "video_restored",
    ]);
  });

  it("rolls back video state changes if audit insertion fails and preserves existing 0006 audit rows through migration 0007", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Rollback Creator",
      email: "c4-rb-creator@example.com",
      handle: "c4-rb-creator",
    });
    const reporter = await registerUser(baseUrl, {
      name: "Rollback Reporter",
      email: "c4-rb-rep@example.com",
      handle: "c4-rb-rep",
    });
    const admin = await registerUser(baseUrl, {
      name: "Rollback Admin",
      email: "c4-rb-admin@example.com",
      handle: "c4-rb-admin",
      role: "admin",
    });

    const videoId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Rollback & Snapshot Target",
    });
    const repRes = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter.cookie,
      input: { videoPublicId: videoId, category: "inappropriate" },
    });
    expect(repRes.status).toBe(200);

    // Trigger rollback when audit insertion fails
    const sqlite = getSqliteClient()!;
    sqlite.exec(`
      CREATE TRIGGER fail_audit_insert
      BEFORE INSERT ON moderation_audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'simulated audit failure');
      END;
    `);

    const failedBlock = await trpcCall(baseUrl, "admin.blockVideo", {
      cookie: admin.cookie,
      input: { videoPublicId: videoId, reason: "Should rollback atomically" },
    });
    expect(failedBlock.status).toBe(500);

    sqlite.exec("DROP TRIGGER fail_audit_insert;");

    const db = await getDb();
    const [vidRow] = await db.select().from(videos).where(eq(videos.publicId, videoId)).limit(1);
    expect(vidRow?.status).toBe("ready"); // Rolled back cleanly!

    const auditRows = await db
      .select()
      .from(moderationAuditLogs)
      .where(eq(moderationAuditLogs.videoPublicId, videoId));
    expect(auditRows.some((r) => r.action === "video_blocked")).toBe(false);

    // Report submission/dismissal never auto-blocks video; deleted video preserves target snapshot
    const reportPublicId = repRes.body.result.data.json.publicId as string;
    await trpcCall(baseUrl, "report.adminClaim", {
      cookie: admin.cookie,
      input: { reportPublicId },
    });
    await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: admin.cookie,
      input: { reportPublicId, status: "resolved", resolutionNote: "Report resolved without block" },
    });

    const [afterReportVid] = await db
      .select()
      .from(videos)
      .where(eq(videos.publicId, videoId))
      .limit(1);
    expect(afterReportVid?.status).toBe("ready");

    // Delete video and confirm getVideoModerationTarget retains snapshot & history
    await trpcCall(baseUrl, "video.delete", {
      cookie: creator.cookie,
      input: { publicId: videoId },
    });
    const deletedTarget = await trpcCall(baseUrl, "admin.getVideoModerationTarget", {
      method: "GET",
      cookie: admin.cookie,
      input: { videoPublicId: videoId },
    });
    expect(deletedTarget.status).toBe(200);
    expect(deletedTarget.body.result.data.json.videoExists).toBe(false);
    expect(deletedTarget.body.result.data.json.titleSnapshot).toBe("Rollback & Snapshot Target");
    expect(deletedTarget.body.result.data.json.reportCounts.resolved).toBe(1);
    expect(deletedTarget.body.result.data.json.history.length).toBeGreaterThanOrEqual(3);

    // Verify 0006 -> 0007 migration preserves existing C3 audit records cleanly
    closeDb();
    const legacyMigrationsDir = fs.mkdtempSync(path.join(tmpDir, "legacy-0006-"));
    fs.cpSync(path.resolve(process.cwd(), "drizzle"), legacyMigrationsDir, { recursive: true });
    for (const f of fs.readdirSync(legacyMigrationsDir).filter((n) => n.startsWith("0007_"))) {
      fs.rmSync(path.join(legacyMigrationsDir, f));
    }
    const journalPath = path.join(legacyMigrationsDir, "meta", "_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    journal.entries = journal.entries.filter((e: any) => e.idx < 7);
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2));

    const upgradeDbPath = path.join(tmpDir, "upgrade-0007.db");
    vi.stubEnv("DATABASE_URL", upgradeDbPath);
    await initializeDatabase(legacyMigrationsDir);
    closeDb();

    // Seed legacy 0006 user + video + report + audit row directly via SQLite
    const preClient = new Database(upgradeDbPath);
    const nowMs = Date.now();
    preClient
      .prepare("INSERT INTO users (openId, name, role, createdAt, updatedAt, lastSignedIn) VALUES (?, ?, ?, ?, ?, ?)")
      .run("u-0006", "Legacy Reporter", "user", nowMs, nowMs, nowMs);
    const uRow = preClient.prepare("SELECT id FROM users WHERE openId = 'u-0006'").get() as { id: number };
    preClient
      .prepare("INSERT INTO videos (publicId, userId, title, videoUrl, visibility, status, durationSeconds, viewsCount, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("vid-0006", uRow.id, "Legacy Reported Video", "/api/media/video/vid-0006", "public", "ready", 60, 0, nowMs, nowMs);
    const vRow = preClient.prepare("SELECT id FROM videos WHERE publicId = 'vid-0006'").get() as { id: number };
    preClient
      .prepare("INSERT INTO video_reports (publicId, videoId, videoPublicId, videoTitleSnapshot, videoOwnerUserId, reporterUserId, category, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("rep-0006", vRow.id, "vid-0006", "Legacy Reported Video", uRow.id, uRow.id, "spam_misleading", "pending", nowMs, nowMs);
    const rRow = preClient.prepare("SELECT id FROM video_reports WHERE publicId = 'rep-0006'").get() as { id: number };
    preClient
      .prepare("INSERT INTO moderation_audit_logs (reportId, reportPublicId, videoId, actorUserId, action, fromStatus, toStatus, note, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(rRow.id, "rep-0006", vRow.id, uRow.id, "report_created", null, "pending", "Legacy note", nowMs);
    preClient.close();

    // Upgrade through 0007
    const upgradedDb = await initializeDatabase();
    const migratedAudits = await upgradedDb
      .select()
      .from(moderationAuditLogs)
      .where(eq(moderationAuditLogs.reportPublicId, "rep-0006"));
    expect(migratedAudits).toHaveLength(1);
    expect(migratedAudits[0]?.targetType).toBe("report");
    expect(migratedAudits[0]?.videoPublicId).toBe("vid-0006");
    expect(migratedAudits[0]?.note).toBe("Legacy note");
    expect(migratedAudits[0]?.toStatus).toBe("pending");
    closeDb();
  });

  it("maintains consistent multi-page filtered searchReports ordering across mutations without skipping or duplicating items", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Queue Creator",
      email: "c4-queue-creator@example.com",
      handle: "c4-queue-creator",
    });
    const reporter = await registerUser(baseUrl, {
      name: "Queue Reporter",
      email: "c4-queue-rep@example.com",
      handle: "c4-queue-rep",
    });
    const admin = await registerUser(baseUrl, {
      name: "Queue Admin",
      email: "c4-queue-admin@example.com",
      handle: "c4-queue-admin",
      role: "admin",
    });

    const db = await getDb();
    const insertedVideos = await db
      .insert(videos)
      .values(
        Array.from({ length: 25 }, (_, i) => ({
          publicId: `qvid-${String(i + 1).padStart(2, "0")}`,
          userId: creator.userId,
          title: `Filtered Queue Target ${i + 1}`,
          videoUrl: `/api/media/video/qvid-${String(i + 1).padStart(2, "0")}`,
          visibility: "public" as const,
          status: "ready" as const,
          durationSeconds: 60,
        }))
      )
      .returning();

    const baseMs = Date.now() - 100_000;
    const insertedReports = await db
      .insert(videoReports)
      .values(
        insertedVideos.map((v, i) => ({
          publicId: `qrep-${String(i + 1).padStart(2, "0")}`,
          videoId: v.id,
          videoPublicId: v.publicId,
          videoTitleSnapshot: v.title,
          videoOwnerUserId: creator.userId,
          reporterUserId: reporter.userId,
          category: "spam_misleading" as const,
          status: "pending" as const,
          createdAt: new Date(baseMs + i * 1000),
          updatedAt: new Date(baseMs + i * 1000),
        }))
      )
      .returning();
    expect(insertedReports).toHaveLength(25);

    // Load page 1 (offset 0, limit 10) and page 2 (offset 10, limit 10)
    const p1 = await trpcCall(baseUrl, "admin.searchReports", {
      method: "GET",
      cookie: admin.cookie,
      input: { status: "pending", category: "spam_misleading", search: "Filtered Queue", limit: 10, offset: 0 },
    });
    const p2 = await trpcCall(baseUrl, "admin.searchReports", {
      method: "GET",
      cookie: admin.cookie,
      input: { status: "pending", category: "spam_misleading", search: "Filtered Queue", limit: 10, offset: 10 },
    });
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p1.body.result.data.json.items).toHaveLength(10);
    expect(p2.body.result.data.json.items).toHaveLength(10);

    // Mutate an item on page 1 (claim it so it leaves `pending`)
    const claimedPublicId = p1.body.result.data.json.items[2].publicId as string;
    const claimRes = await trpcCall(baseUrl, "report.adminClaim", {
      cookie: admin.cookie,
      input: { reportPublicId: claimedPublicId },
    });
    expect(claimRes.status).toBe(200);

    // Refresh from offset 0 through all pages preserving active filters -> 24 remaining items, zero skips, zero duplicates
    const refreshedAll: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = await trpcCall(baseUrl, "admin.searchReports", {
        method: "GET",
        cookie: admin.cookie,
        input: {
          status: "pending",
          category: "spam_misleading",
          search: "Filtered Queue",
          limit: 10,
          offset,
        },
      });
      expect(page.status).toBe(200);
      refreshedAll.push(...page.body.result.data.json.items.map((it: any) => it.publicId));
      offset = page.body.result.data.json.nextOffset;
    }

    expect(refreshedAll).toHaveLength(24);
    expect(new Set(refreshedAll).size).toBe(24);
    expect(refreshedAll).not.toContain(claimedPublicId);
  });
});
