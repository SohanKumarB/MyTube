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
import { closeDb, getDb, initializeDatabase } from "./db";

function makeSampleMp4(payload = "REPORTING-MP4-DATA"): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
  ]);
  return Buffer.concat([header, Buffer.from(payload, "utf8")]);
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
  opts: { title: string; visibility?: "public" | "unlisted" | "private"; durationSeconds?: number }
): Promise<string> {
  const up = (await (
    await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makeSampleMp4(),
    })
  ).json()) as { storageKey: string };

  const vid = await trpcCall(baseUrl, "video.create", {
    cookie,
    input: {
      title: opts.title,
      visibility: opts.visibility ?? "public",
      durationSeconds: opts.durationSeconds ?? 120,
      videoStorageKey: up.storageKey,
    },
  });
  return vid.body.result.data.json.publicId as string;
}

describe("Phase 4 Stage C3: Content Reporting & Moderation Workflow", () => {
  let tmpDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phase4c3-"));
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
    vi.useRealTimers();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    closeDb();
    vi.unstubAllEnvs();
    clearRateLimits();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces authentication, controlled validation, self-report prevention, and preserves video state", async () => {
    const unauthSubmit = await trpcCall(baseUrl, "report.submit", {
      input: { videoPublicId: "any-vid", category: "spam_misleading" },
    });
    expect(unauthSubmit.status).toBe(401);

    const unauthStatus = await trpcCall(baseUrl, "report.getMyVideoStatus", {
      method: "GET",
      input: { videoPublicId: "any-vid" },
    });
    expect(unauthStatus.status).toBe(401);

    const unauthList = await trpcCall(baseUrl, "report.listMine", { method: "GET" });
    expect(unauthList.status).toBe(401);

    const creator = await registerUser(baseUrl, {
      name: "Creator C3",
      email: "creator-c3@example.com",
      handle: "creator-c3",
    });
    const reporter = await registerUser(baseUrl, {
      name: "Reporter C3",
      email: "reporter-c3@example.com",
      handle: "reporter-c3",
    });

    const videoPublicId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Valid Video For Reporting",
    });

    // Self-reporting rejected
    const selfReport = await trpcCall(baseUrl, "report.submit", {
      cookie: creator.cookie,
      input: { videoPublicId, category: "spam_misleading" },
    });
    expect(selfReport.status).toBe(400);

    // Invalid category rejected
    const badCat = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter.cookie,
      input: { videoPublicId, category: "made_up_reason" },
    });
    expect(badCat.status).toBe(400);

    // Description > 1000 chars rejected
    const tooLong = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter.cookie,
      input: {
        videoPublicId,
        category: "spam_misleading",
        description: "x".repeat(1001),
      },
    });
    expect(tooLong.status).toBe(400);

    // `other` without >= 10 non-whitespace chars rejected
    const badOther = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter.cookie,
      input: {
        videoPublicId,
        category: "other",
        description: "   short  ",
      },
    });
    expect(badOther.status).toBe(400);

    // Whitespace-only description on standard category becomes null
    const validWhitespace = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter.cookie,
      input: {
        videoPublicId,
        category: "harassment_bullying",
        description: "    \t\n   ",
      },
    });
    expect(validWhitespace.status).toBe(200);
    const created = validWhitespace.body.result.data.json;
    expect(created.status).toBe("pending");
    expect(created.category).toBe("harassment_bullying");

    const db = await getDb();
    const [storedReport] = await db
      .select()
      .from(videoReports)
      .where(eq(videoReports.publicId, created.publicId))
      .limit(1);
    expect(storedReport?.description).toBeNull();
    expect(storedReport?.reporterUserId).toBe(reporter.userId);

    // Initial report_created audit entry recorded transactionally
    const logs = await db
      .select()
      .from(moderationAuditLogs)
      .where(eq(moderationAuditLogs.reportPublicId, created.publicId));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.action).toBe("report_created");
    expect(logs[0]?.actorUserId).toBe(reporter.userId);
    expect(logs[0]?.fromStatus).toBeNull();
    expect(logs[0]?.toStatus).toBe("pending");

    // Video status and visibility remain unchanged after report submission
    const [vidRow] = await db
      .select()
      .from(videos)
      .where(eq(videos.publicId, videoPublicId))
      .limit(1);
    expect(vidRow?.status).toBe("ready");
    expect(vidRow?.visibility).toBe("public");

    // Reporter status and list reflect only the user's report
    const statusRes = await trpcCall(baseUrl, "report.getMyVideoStatus", {
      method: "GET",
      cookie: reporter.cookie,
      input: { videoPublicId },
    });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.result.data.json.hasActiveReport).toBe(true);
    expect(statusRes.body.result.data.json.activeReport.publicId).toBe(created.publicId);

    // `other` with meaningful >= 10 char description succeeds on another video
    const video2Id = await uploadAndCreateVideo(baseUrl, creator.cookie, { title: "Second Video" });
    const validOther = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter.cookie,
      input: {
        videoPublicId: video2Id,
        category: "other",
        description: "Misleading timestamp instructions at 01:20.",
      },
    });
    expect(validOther.status).toBe(200);
  });

  it("blocks duplicate active reports including concurrent Promise.all, allows distinct reporters and re-reporting after resolution", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Dup Creator",
      email: "dup-creator-c3@example.com",
      handle: "dup-creator-c3",
    });
    const reporter1 = await registerUser(baseUrl, {
      name: "Dup Reporter 1",
      email: "dup-rep1-c3@example.com",
      handle: "dup-rep1-c3",
    });
    const reporter2 = await registerUser(baseUrl, {
      name: "Dup Reporter 2",
      email: "dup-rep2-c3@example.com",
      handle: "dup-rep2-c3",
    });
    const admin = await registerUser(baseUrl, {
      name: "Dup Admin",
      email: "dup-admin-c3@example.com",
      handle: "dup-admin-c3",
      role: "admin",
    });

    const videoPublicId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Duplicate Target Video",
    });

    // Concurrent duplicate Promise.all from reporter1 -> exactly 1 succeeds, 1 gets 409 CONFLICT
    const [rA, rB] = await Promise.all([
      trpcCall(baseUrl, "report.submit", {
        cookie: reporter1.cookie,
        input: { videoPublicId, category: "spam_misleading" },
      }),
      trpcCall(baseUrl, "report.submit", {
        cookie: reporter1.cookie,
        input: { videoPublicId, category: "copyright" },
      }),
    ]);

    const statuses = [rA.status, rB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    // Sequential duplicate also returns 409
    const seqDup = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter1.cookie,
      input: { videoPublicId, category: "inappropriate" },
    });
    expect(seqDup.status).toBe(409);

    // Distinct reporter2 can report the same video
    const rep2Res = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter2.cookie,
      input: { videoPublicId, category: "inappropriate" },
    });
    expect(rep2Res.status).toBe(200);

    const firstReportPublicId =
      rA.status === 200 ? rA.body.result.data.json.publicId : rB.body.result.data.json.publicId;

    // Admin claims & dismisses reporter1's first report
    const claimRes = await trpcCall(baseUrl, "report.adminClaim", {
      cookie: admin.cookie,
      input: { reportPublicId: firstReportPublicId },
    });
    expect(claimRes.status).toBe(200);

    const dismissRes = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: admin.cookie,
      input: {
        reportPublicId: firstReportPublicId,
        status: "dismissed",
        resolutionNote: "Reviewed metadata; no policy violation observed.",
      },
    });
    expect(dismissRes.status).toBe(200);

    // Active report check is now false, and reporter1 can re-report later if needed
    const afterStatus = await trpcCall(baseUrl, "report.getMyVideoStatus", {
      method: "GET",
      cookie: reporter1.cookie,
      input: { videoPublicId },
    });
    expect(afterStatus.status).toBe(200);
    expect(afterStatus.body.result.data.json.hasActiveReport).toBe(false);

    const reReport = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter1.cookie,
      input: { videoPublicId, category: "harmful_dangerous", description: "Video edited later." },
    });
    expect(reReport.status).toBe(200);
    expect(reReport.body.result.data.json.publicId).not.toBe(firstReportPublicId);
  });

  it("enforces privacy, role-based moderator authorization, and strips sensitive user account fields", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Privacy Creator",
      email: "priv-creator-c3@example.com",
      handle: "priv-creator-c3",
    });
    const reporterA = await registerUser(baseUrl, {
      name: "Reporter Alpha",
      email: "secret-alpha-email@example.com",
      handle: "reporter-alpha",
    });
    const reporterB = await registerUser(baseUrl, {
      name: "Reporter Beta",
      email: "secret-beta-email@example.com",
      handle: "reporter-beta",
    });
    const admin = await registerUser(baseUrl, {
      name: "Mod Admin",
      email: "secret-admin-email@example.com",
      handle: "mod-admin-c3",
      role: "admin",
    });

    const videoPublicId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Privacy Target",
    });

    const subA = await trpcCall(baseUrl, "report.submit", {
      cookie: reporterA.cookie,
      input: { videoPublicId, category: "spam_misleading", description: "Alpha report details" },
    });
    expect(subA.status).toBe(200);
    const reportPublicId = subA.body.result.data.json.publicId;

    // Reporter B sees neither Reporter A's active status nor listMine entries
    const statusB = await trpcCall(baseUrl, "report.getMyVideoStatus", {
      method: "GET",
      cookie: reporterB.cookie,
      input: { videoPublicId },
    });
    expect(statusB.status).toBe(200);
    expect(statusB.body.result.data.json.hasActiveReport).toBe(false);

    const listB = await trpcCall(baseUrl, "report.listMine", {
      method: "GET",
      cookie: reporterB.cookie,
    });
    expect(listB.status).toBe(200);
    expect(listB.body.result.data.json.items).toEqual([]);

    // Non-admins receive 403 FORBIDDEN on all moderator endpoints
    for (const [proc, method, input] of [
      ["report.adminList", "GET", undefined],
      ["report.adminGetById", "GET", { reportPublicId }],
      ["report.adminClaim", "POST", { reportPublicId }],
      [
        "report.adminUpdateStatus",
        "POST",
        { reportPublicId, status: "resolved", resolutionNote: "Attempted hijack" },
      ],
    ] as const) {
      const denied = await trpcCall(baseUrl, proc, {
        method,
        cookie: reporterB.cookie,
        input,
      });
      expect(denied.status).toBe(403);
    }

    // Admin claims & resolves with internal resolutionNote
    await trpcCall(baseUrl, "report.adminClaim", {
      cookie: admin.cookie,
      input: { reportPublicId },
    });
    await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: admin.cookie,
      input: {
        reportPublicId,
        status: "resolved",
        resolutionNote: "Internal moderator decision note XYZ",
      },
    });

    // listMine never exposes internal moderator resolution notes or moderator IDs
    const listA = await trpcCall(baseUrl, "report.listMine", {
      method: "GET",
      cookie: reporterA.cookie,
    });
    expect(listA.status).toBe(200);
    expect(listA.body.result.data.json.items).toHaveLength(1);
    const serializedMine = JSON.stringify(listA.body);
    expect(serializedMine).not.toContain("Internal moderator decision note XYZ");
    expect(serializedMine).not.toContain("assignedModeratorId");
    expect(serializedMine).not.toContain("reviewedByUserId");

    // Admin endpoints succeed and never expose emails, credentials, openId, or hashes
    const adminList = await trpcCall(baseUrl, "report.adminList", {
      method: "GET",
      cookie: admin.cookie,
      input: { status: "resolved" },
    });
    expect(adminList.status).toBe(200);
    expect(adminList.body.result.data.json.items).toHaveLength(1);

    const adminDetail = await trpcCall(baseUrl, "report.adminGetById", {
      method: "GET",
      cookie: admin.cookie,
      input: { reportPublicId },
    });
    expect(adminDetail.status).toBe(200);
    const detailSerialized = JSON.stringify([adminList.body, adminDetail.body]);
    expect(detailSerialized).not.toContain("secret-alpha-email@example.com");
    expect(detailSerialized).not.toContain("secret-admin-email@example.com");
    expect(detailSerialized).not.toContain("passwordHash");
    expect(detailSerialized).not.toContain("tokenHash");
    expect(detailSerialized).not.toContain("openId");
  });

  it("enforces per-user (5/15m, 20/24h) and per-IP (10/15m) rate limits returning HTTP 429", async () => {
    const creator = await registerUser(baseUrl, {
      name: "RL Creator",
      email: "rl-creator-c3@example.com",
      handle: "rl-creator-c3",
    });
    const reporter1 = await registerUser(baseUrl, {
      name: "RL Reporter 1",
      email: "rl-rep1-c3@example.com",
      handle: "rl-rep1-c3",
    });
    const reporter2 = await registerUser(baseUrl, {
      name: "RL Reporter 2",
      email: "rl-rep2-c3@example.com",
      handle: "rl-rep2-c3",
    });
    const reporter3 = await registerUser(baseUrl, {
      name: "RL Reporter 3",
      email: "rl-rep3-c3@example.com",
      handle: "rl-rep3-c3",
    });
    const reporter4 = await registerUser(baseUrl, {
      name: "RL Reporter 4",
      email: "rl-rep4-c3@example.com",
      handle: "rl-rep4-c3",
    });

    const videoIds: string[] = [];
    for (let i = 0; i < 22; i += 1) {
      videoIds.push(await uploadAndCreateVideo(baseUrl, creator.cookie, { title: `RL Video ${i}` }));
    }

    // Fake Date only so HTTP I/O continues normally while advancing rate-limit windows
    const baseTime = new Date("2026-06-01T10:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(baseTime);

    // 1. Per-user 5 / 15m limit
    for (let i = 0; i < 5; i += 1) {
      const ok = await trpcCall(baseUrl, "report.submit", {
        cookie: reporter1.cookie,
        input: { videoPublicId: videoIds[i], category: "spam_misleading" },
      });
      expect(ok.status).toBe(200);
    }
    const sixthWithin15m = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter1.cookie,
      input: { videoPublicId: videoIds[5], category: "spam_misleading" },
    });
    expect(sixthWithin15m.status).toBe(429);

    // 2. Per-user 20 / 24h limit across four 15m windows (already submitted 5; submit 15 more)
    for (let batch = 1; batch <= 3; batch += 1) {
      vi.setSystemTime(new Date(baseTime.getTime() + batch * 16 * 60_000));
      for (let j = 0; j < 5; j += 1) {
        const idx = batch * 5 + j;
        const ok = await trpcCall(baseUrl, "report.submit", {
          cookie: reporter1.cookie,
          input: { videoPublicId: videoIds[idx], category: "copyright" },
        });
        expect(ok.status).toBe(200);
      }
    }

    // Advance past 15m window (still within 24h) -> 21st report hits 20/24h daily limit
    vi.setSystemTime(new Date(baseTime.getTime() + 4 * 16 * 60_000));
    const twentyFirstWithin24h = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter1.cookie,
      input: { videoPublicId: videoIds[20], category: "copyright" },
    });
    expect(twentyFirstWithin24h.status).toBe(429);

    // 3. Per-IP 10 / 15m limit across distinct users on 127.0.0.1
    clearRateLimits();
    for (let i = 0; i < 5; i += 1) {
      expect(
        (
          await trpcCall(baseUrl, "report.submit", {
            cookie: reporter2.cookie,
            input: { videoPublicId: videoIds[i], category: "inappropriate" },
          })
        ).status
      ).toBe(200);
    }
    for (let i = 5; i < 10; i += 1) {
      expect(
        (
          await trpcCall(baseUrl, "report.submit", {
            cookie: reporter3.cookie,
            input: { videoPublicId: videoIds[i], category: "inappropriate" },
          })
        ).status
      ).toBe(200);
    }
    // 11th report from reporter4 on same IP hits 10/15m IP cap
    const eleventhSameIp = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter4.cookie,
      input: { videoPublicId: videoIds[10], category: "inappropriate" },
    });
    expect(eleventhSameIp.status).toBe(429);
  });

  it("enforces moderation state machine, concurrent moderator conflict protection, and chronological audit trail", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Mod Flow Creator",
      email: "modflow-creator@example.com",
      handle: "modflow-creator",
    });
    const reporter = await registerUser(baseUrl, {
      name: "Mod Flow Reporter",
      email: "modflow-reporter@example.com",
      handle: "modflow-reporter",
    });
    const admin1 = await registerUser(baseUrl, {
      name: "Admin One",
      email: "modflow-admin1@example.com",
      handle: "modflow-admin1",
      role: "admin",
    });
    const admin2 = await registerUser(baseUrl, {
      name: "Admin Two",
      email: "modflow-admin2@example.com",
      handle: "modflow-admin2",
      role: "admin",
    });

    const videoId1 = await uploadAndCreateVideo(baseUrl, creator.cookie, { title: "Mod Video 1" });
    const videoId2 = await uploadAndCreateVideo(baseUrl, creator.cookie, { title: "Mod Video 2" });

    const r1 = (
      await trpcCall(baseUrl, "report.submit", {
        cookie: reporter.cookie,
        input: { videoPublicId: videoId1, category: "harmful_dangerous" },
      })
    ).body.result.data.json.publicId as string;

    const r2 = (
      await trpcCall(baseUrl, "report.submit", {
        cookie: reporter.cookie,
        input: { videoPublicId: videoId2, category: "spam_misleading" },
      })
    ).body.result.data.json.publicId as string;

    // Cannot skip reviewing (pending -> resolved directly is 409 CONFLICT)
    const skipReview = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: admin1.cookie,
      input: {
        reportPublicId: r1,
        status: "resolved",
        resolutionNote: "Skipping review step",
      },
    });
    expect(skipReview.status).toBe(409);

    // Concurrent claim race between admin1 and admin2 on r1 -> 1 wins (200), 1 gets 409
    const [claim1, claim2] = await Promise.all([
      trpcCall(baseUrl, "report.adminClaim", {
        cookie: admin1.cookie,
        input: { reportPublicId: r1 },
      }),
      trpcCall(baseUrl, "report.adminClaim", {
        cookie: admin2.cookie,
        input: { reportPublicId: r1 },
      }),
    ]);
    expect([claim1.status, claim2.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const winnerAdmin = claim1.status === 200 ? admin1 : admin2;
    const loserAdmin = claim1.status === 200 ? admin2 : admin1;

    // Loser admin cannot overwrite winner's claimed report
    const hijackAttempt = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: loserAdmin.cookie,
      input: {
        reportPublicId: r1,
        status: "dismissed",
        resolutionNote: "Unauthorized overwrite",
      },
    });
    expect(hijackAttempt.status).toBe(409);

    // Resolution note required for resolved/dismissed
    const missingNote = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: winnerAdmin.cookie,
      input: { reportPublicId: r1, status: "resolved", resolutionNote: "  " },
    });
    expect(missingNote.status).toBe(400);

    // Winner resolves r1
    const resolved = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: winnerAdmin.cookie,
      input: {
        reportPublicId: r1,
        status: "resolved",
        resolutionNote: "Confirmed violation and documented case.",
      },
    });
    expect(resolved.status).toBe(200);
    expect(resolved.body.result.data.json.status).toBe("resolved");

    // Terminal state cannot be reopened or changed to dismissed
    const reopen = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: winnerAdmin.cookie,
      input: { reportPublicId: r1, status: "reviewing" },
    });
    expect(reopen.status).toBe(409);

    const flipTerminal = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: winnerAdmin.cookie,
      input: {
        reportPublicId: r1,
        status: "dismissed",
        resolutionNote: "Trying to flip terminal status",
      },
    });
    expect(flipTerminal.status).toBe(409);

    // Verify full chronological audit history for r1
    const detail = await trpcCall(baseUrl, "report.adminGetById", {
      method: "GET",
      cookie: admin1.cookie,
      input: { reportPublicId: r1 },
    });
    expect(detail.status).toBe(200);
    const auditLogs = detail.body.result.data.json.auditLogs;
    expect(auditLogs).toHaveLength(3);
    expect(auditLogs.map((l: any) => l.action)).toEqual([
      "report_created",
      "report_assigned",
      "report_resolved",
    ]);
    expect(auditLogs[0].actor.userId).toBe(reporter.userId);
    expect(auditLogs[1].actor.userId).toBe(winnerAdmin.userId);
    expect(auditLogs[2].actor.userId).toBe(winnerAdmin.userId);

    // r2 can also transition pending -> reviewing via adminUpdateStatus, then dismissed
    const moveReviewing = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: admin2.cookie,
      input: { reportPublicId: r2, status: "reviewing", resolutionNote: "Taking ownership" },
    });
    expect(moveReviewing.status).toBe(200);
    const dismissR2 = await trpcCall(baseUrl, "report.adminUpdateStatus", {
      cookie: admin2.cookie,
      input: { reportPublicId: r2, status: "dismissed", resolutionNote: "No violation found" },
    });
    expect(dismissR2.status).toBe(200);
  });

  it("enforces private/blocked/processing access rules and preserves deleted-video report snapshots for moderation", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Del Creator",
      email: "del-creator-c3@example.com",
      handle: "del-creator-c3",
    });
    const reporter = await registerUser(baseUrl, {
      name: "Del Reporter",
      email: "del-reporter-c3@example.com",
      handle: "del-reporter-c3",
    });
    const admin = await registerUser(baseUrl, {
      name: "Del Admin",
      email: "del-admin-c3@example.com",
      handle: "del-admin-c3",
      role: "admin",
    });

    const privId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Private Secret",
      visibility: "private",
    });
    const db = await getDb();
    await db.insert(videos).values([
      {
        publicId: "c3-blocked-vid",
        userId: creator.userId,
        title: "Blocked Video",
        videoUrl: "/api/media/video/c3-blocked-vid",
        visibility: "public",
        status: "blocked",
        durationSeconds: 60,
      },
      {
        publicId: "c3-proc-vid",
        userId: creator.userId,
        title: "Processing Video",
        videoUrl: "/api/media/video/c3-proc-vid",
        visibility: "public",
        status: "processing",
        durationSeconds: 60,
      },
    ]);

    for (const inaccessibleId of [privId, "c3-blocked-vid", "c3-proc-vid"]) {
      const denied = await trpcCall(baseUrl, "report.submit", {
        cookie: reporter.cookie,
        input: { videoPublicId: inaccessibleId, category: "inappropriate" },
      });
      expect(denied.status).toBe(403);
    }

    // Create public video, report it, then creator deletes it
    const deletableId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Soon Deleted Video Title",
    });
    const submitRes = await trpcCall(baseUrl, "report.submit", {
      cookie: reporter.cookie,
      input: {
        videoPublicId: deletableId,
        category: "copyright",
        description: "Preserved after deletion.",
      },
    });
    expect(submitRes.status).toBe(200);
    const reportPublicId = submitRes.body.result.data.json.publicId as string;

    const delRes = await trpcCall(baseUrl, "video.delete", {
      cookie: creator.cookie,
      input: { publicId: deletableId },
    });
    expect(delRes.status).toBe(200);

    // Report and snapshot remain intact with videoId = NULL
    const [rowAfterDelete] = await db
      .select()
      .from(videoReports)
      .where(eq(videoReports.publicId, reportPublicId))
      .limit(1);
    expect(rowAfterDelete?.videoId).toBeNull();
    expect(rowAfterDelete?.videoPublicId).toBe(deletableId);
    expect(rowAfterDelete?.videoTitleSnapshot).toBe("Soon Deleted Video Title");

    // Admin detail reflects video: null & videoAvailable: false while still allowing claim + resolve
    const detailBefore = await trpcCall(baseUrl, "report.adminGetById", {
      method: "GET",
      cookie: admin.cookie,
      input: { reportPublicId },
    });
    expect(detailBefore.status).toBe(200);
    expect(detailBefore.body.result.data.json.video).toBeNull();
    expect(detailBefore.body.result.data.json.videoAvailable).toBe(false);
    expect(detailBefore.body.result.data.json.videoTitleSnapshot).toBe("Soon Deleted Video Title");

    expect(
      (
        await trpcCall(baseUrl, "report.adminClaim", {
          cookie: admin.cookie,
          input: { reportPublicId },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await trpcCall(baseUrl, "report.adminUpdateStatus", {
          cookie: admin.cookie,
          input: {
            reportPublicId,
            status: "resolved",
            resolutionNote: "Uploader already removed the video; closing report.",
          },
        })
      ).status
    ).toBe(200);
  });

  it("applies migration 0006 cleanly to both fresh and pre-existing databases", async () => {
    closeDb();

    // Test fresh database initialization
    const freshDbPath = path.join(tmpDir, "fresh-0006.db");
    vi.stubEnv("DATABASE_URL", freshDbPath);
    await initializeDatabase();
    closeDb();

    const freshClient = new Database(freshDbPath);
    const freshTables = freshClient
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r: any) => r.name);
    expect(freshTables).toContain("video_reports");
    expect(freshTables).toContain("moderation_audit_logs");
    const freshIndexes = freshClient
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((r: any) => r.name);
    expect(freshIndexes).toContain("video_reports_active_user_video_idx");
    freshClient.close();

    // Test upgrade from pre-0006 (0000..0005) database with existing user data
    const legacyMigrationsDir = fs.mkdtempSync(path.join(tmpDir, "legacy-drizzle-"));
    fs.cpSync(path.resolve(process.cwd(), "drizzle"), legacyMigrationsDir, { recursive: true });
    // Remove 0006 sql + entry from temporary copy to simulate existing pre-0006 database
    const sqlFiles = fs.readdirSync(legacyMigrationsDir).filter((f) => f.startsWith("0006_"));
    for (const f of sqlFiles) fs.rmSync(path.join(legacyMigrationsDir, f));
    const journalPath = path.join(legacyMigrationsDir, "meta", "_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    journal.entries = journal.entries.filter((e: any) => e.idx < 6);
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2));

    const upgradeDbPath = path.join(tmpDir, "upgrade-0006.db");
    vi.stubEnv("DATABASE_URL", upgradeDbPath);
    const preDb = await initializeDatabase(legacyMigrationsDir);
    await preDb
      .insert(users)
      .values({ openId: "legacy-c3-user", name: "Legacy User", role: "user" });
    closeDb();

    // Now run full migrations (including 0006) against that pre-existing DB
    const upgradedDb = await initializeDatabase();
    const preserved = await upgradedDb
      .select()
      .from(users)
      .where(eq(users.openId, "legacy-c3-user"));
    expect(preserved).toHaveLength(1);
    expect(preserved[0]?.name).toBe("Legacy User");
    closeDb();
  });
});
