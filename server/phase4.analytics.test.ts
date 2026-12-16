import { COOKIE_NAME } from "@shared/const";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  comments,
  subscriptions,
  users,
  videoDailyMetrics,
  videoLikes,
  videos,
} from "../drizzle/schema";
import { PlaybackTelemetryController } from "../client/src/lib/playbackHeartbeat";
import {
  addUtcDays,
  compareVideos,
  computeAvgTrackedWatchSeconds,
  computeSafeRatio,
  getCreatorOverview,
  getVideoPerformance,
  MAX_ALL_TIME_DAYS,
} from "./analyticsDb";
import { createApp } from "./_core/index";
import { clearRateLimits } from "./_core/rateLimit";
import { closeDb, getDb, incrementVideoViews, toUtcDayKey } from "./db";
import {
  clearPlaybackSessions,
  getActivePlaybackSessionCount,
  MAX_ACTIVE_SESSIONS,
  MAX_INTERVAL_CREDIT_SECONDS,
  recordPlaybackHeartbeat,
  SESSION_TTL_MS,
  startPlaybackSession,
} from "./playbackTelemetry";

function makeSampleMp4(payload = "ANALYTICS-MP4-DATA"): Buffer {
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
  opts: { name: string; email: string; handle: string }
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
      durationSeconds: opts.durationSeconds ?? 180,
      videoStorageKey: up.storageKey,
    },
  });
  return vid.body.result.data.json.publicId as string;
}

describe("Phase 4 Stage C1: Creator Analytics & Watch-Time Telemetry", () => {
  let tmpDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    clearPlaybackSessions();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phase4c1-"));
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
    clearPlaybackSessions();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns empty creator overview with zero-filled buckets and strict auth isolation", async () => {
    const unauth = await trpcCall(baseUrl, "analytics.getCreatorOverview", {
      method: "GET",
    });
    expect(unauth.status).toBe(401);

    const newCreator = await registerUser(baseUrl, {
      name: "New Creator",
      email: "new-c1@example.com",
      handle: "new-c1",
    });

    const res7 = await trpcCall(baseUrl, "analytics.getCreatorOverview", {
      method: "GET",
      cookie: newCreator.cookie,
      input: { range: "7d", granularity: "day" },
    });
    expect(res7.status).toBe(200);
    const data7 = res7.body.result.data.json;
    expect(data7.totalVideos).toBe(0);
    expect(data7.publicVideos).toBe(0);
    expect(data7.trackingStartDayKey).toBeNull();
    expect(data7.lifetime).toEqual({
      views: 0,
      likes: 0,
      comments: 0,
      subscribers: 0,
      trackedViews: 0,
      trackedWatchSeconds: 0,
    });
    expect(data7.series).toHaveLength(7);
    expect(data7.series.every((pt: any) => pt.views === 0 && pt.watchSeconds === 0)).toBe(true);
    expect(data7.topVideos).toEqual([]);
  });

  it("aggregates lifetime vs range-filtered metrics, zero-filled daily/weekly buckets, and isolates cross-user analytics", async () => {
    const alice = await registerUser(baseUrl, {
      name: "Alice Analytics",
      email: "alice-c1@example.com",
      handle: "alice-c1",
    });
    const bob = await registerUser(baseUrl, {
      name: "Bob Other",
      email: "bob-c1@example.com",
      handle: "bob-c1",
    });
    const fan1 = await registerUser(baseUrl, {
      name: "Fan 1",
      email: "fan1-c1@example.com",
      handle: "fan1-c1",
    });
    const fan2 = await registerUser(baseUrl, {
      name: "Fan 2",
      email: "fan2-c1@example.com",
      handle: "fan2-c1",
    });

    const aliceVid1 = await uploadAndCreateVideo(baseUrl, alice.cookie, {
      title: "Alice Public Video",
      visibility: "public",
    });
    await uploadAndCreateVideo(baseUrl, alice.cookie, {
      title: "Alice Private Video",
      visibility: "private",
    });
    const bobVid = await uploadAndCreateVideo(baseUrl, bob.cookie, {
      title: "Bob Video",
      visibility: "public",
    });

    const db = await getDb();
    const [aRow1] = await db
      .select()
      .from(videos)
      .where(eq(videos.publicId, aliceVid1))
      .limit(1);
    const [bRow] = await db.select().from(videos).where(eq(videos.publicId, bobVid)).limit(1);

    const anchorNow = new Date("2026-12-15T12:00:00.000Z");
    const todayKey = toUtcDayKey(anchorNow); // 2026-12-15
    const twoDaysAgoKey = addUtcDays(todayKey, -2); // 2026-12-13
    const fortyDaysAgoKey = addUtcDays(todayKey, -40); // 2026-11-05 (outside 30d, inside 90d)

    // Pre-C1 legacy lifetime views on Alice's video (500) + tracked daily rows
    await db.update(videos).set({ viewsCount: 515 }).where(eq(videos.id, aRow1!.id));
    await db.update(videos).set({ viewsCount: 9999 }).where(eq(videos.id, bRow!.id));

    await db.insert(videoDailyMetrics).values([
      {
        videoId: aRow1!.id,
        dayKey: fortyDaysAgoKey,
        viewsCount: 10,
        watchSeconds: 120,
        updatedAt: anchorNow,
      },
      {
        videoId: aRow1!.id,
        dayKey: twoDaysAgoKey,
        viewsCount: 3,
        watchSeconds: 45,
        updatedAt: anchorNow,
      },
      {
        videoId: aRow1!.id,
        dayKey: todayKey,
        viewsCount: 2,
        watchSeconds: 30,
        updatedAt: anchorNow,
      },
      // Bob's metrics must NOT leak into Alice's overview
      {
        videoId: bRow!.id,
        dayKey: todayKey,
        viewsCount: 500,
        watchSeconds: 9000,
        updatedAt: anchorNow,
      },
    ]);

    // Timestamped likes, comments, subscriptions across 40d ago vs 2d ago
    const oldDate = new Date(`${fortyDaysAgoKey}T10:00:00.000Z`);
    const recentDate = new Date(`${twoDaysAgoKey}T10:00:00.000Z`);

    await db.insert(videoLikes).values([
      { userId: fan1.userId, videoId: aRow1!.id, value: 1, createdAt: oldDate },
      { userId: fan2.userId, videoId: aRow1!.id, value: 1, createdAt: recentDate },
      { userId: fan1.userId, videoId: bRow!.id, value: 1, createdAt: recentDate },
    ]);

    await db.insert(comments).values([
      {
        videoId: aRow1!.id,
        userId: fan1.userId,
        body: "Old comment",
        createdAt: oldDate,
        updatedAt: oldDate,
      },
      {
        videoId: aRow1!.id,
        userId: fan2.userId,
        body: "Recent comment",
        createdAt: recentDate,
        updatedAt: recentDate,
      },
      {
        videoId: bRow!.id,
        userId: fan1.userId,
        body: "Bob comment",
        createdAt: recentDate,
        updatedAt: recentDate,
      },
    ]);

    await db.insert(subscriptions).values([
      { subscriberId: fan1.userId, channelUserId: alice.userId, createdAt: oldDate },
      { subscriberId: fan2.userId, channelUserId: alice.userId, createdAt: recentDate },
      { subscriberId: fan1.userId, channelUserId: bob.userId, createdAt: recentDate },
    ]);

    const overview7d = await getCreatorOverview(
      alice.userId,
      { range: "7d", granularity: "day" },
      anchorNow
    );
    expect(overview7d.totalVideos).toBe(2);
    expect(overview7d.publicVideos).toBe(1);
    expect(overview7d.trackingStartDayKey).toBe(fortyDaysAgoKey);
    expect(overview7d.lifetime).toEqual({
      views: 515,
      likes: 2,
      comments: 2,
      subscribers: 2,
      trackedViews: 15,
      trackedWatchSeconds: 195,
    });
    // 7d inRange excludes 40-days-ago metrics and never fabricates legacy 500 views
    expect(overview7d.inRange).toEqual({
      views: 5,
      likes: 1,
      comments: 1,
      newSubscribers: 1,
      watchSeconds: 75,
    });
    expect(overview7d.series).toHaveLength(7);
    const pointTwoDaysAgo = overview7d.series.find((p) => p.bucketKey === twoDaysAgoKey);
    expect(pointTwoDaysAgo).toMatchObject({
      views: 3,
      watchSeconds: 45,
      likes: 1,
      comments: 1,
      newSubscribers: 1,
    });

    // 90d weekly granularity includes 40-days-ago metrics cleanly
    const overview90dWeekly = await getCreatorOverview(
      alice.userId,
      { range: "90d", granularity: "week" },
      anchorNow
    );
    expect(overview90dWeekly.inRange).toEqual({
      views: 15,
      likes: 2,
      comments: 2,
      newSubscribers: 2,
      watchSeconds: 195,
    });
    expect(overview90dWeekly.series.length).toBeGreaterThanOrEqual(13);

    // Bob's overview only sees Bob's own data via tRPC
    const bobApiRes = await trpcCall(baseUrl, "analytics.getCreatorOverview", {
      method: "GET",
      cookie: bob.cookie,
      input: { range: "30d", granularity: "day" },
    });
    expect(bobApiRes.status).toBe(200);
    expect(bobApiRes.body.result.data.json.totalVideos).toBe(1);
    expect(bobApiRes.body.result.data.json.lifetime.views).toBe(9999);
    expect(bobApiRes.body.result.data.json.topVideos[0].publicId).toBe(bobVid);
  });

  it("atomically increments lifetime and UTC daily views across midnight boundary", async () => {
    const creator = await registerUser(baseUrl, {
      name: "UTC Creator",
      email: "utc@example.com",
      handle: "utc-creator",
    });
    const publicId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "UTC Boundary Video",
    });

    const db = await getDb();
    const [videoRow] = await db
      .select()
      .from(videos)
      .where(eq(videos.publicId, publicId))
      .limit(1);

    const beforeMidnight = new Date("2025-12-14T23:59:59.000Z");
    const afterMidnight = new Date("2025-12-15T00:00:00.000Z");

    const c1 = await incrementVideoViews(publicId, beforeMidnight);
    const c2 = await incrementVideoViews(publicId, afterMidnight);
    expect(c1).toBe(1);
    expect(c2).toBe(2);

    // Live HTTP incrementView path updates both lifetime and today's UTC row
    const liveView = await trpcCall(baseUrl, "video.incrementView", {
      input: { publicId },
    });
    expect(liveView.status).toBe(200);
    expect(liveView.body.result.data.json).toMatchObject({ viewsCount: 3, counted: true });

    const metricRows = await db
      .select()
      .from(videoDailyMetrics)
      .where(eq(videoDailyMetrics.videoId, videoRow!.id));

    const byDay = new Map(metricRows.map((r) => [r.dayKey, r.viewsCount]));
    expect(byDay.get("2025-12-14")).toBe(1);
    expect(byDay.get("2025-12-15")).toBe(1);
    expect(byDay.get(toUtcDayKey(new Date()))).toBe(1);
  });

  it("enforces playback telemetry session validation, throttling, anti-replay, non-playing rejection, and access control", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Telemetry Creator",
      email: "tel-creator@example.com",
      handle: "tel-creator",
    });
    const otherUser = await registerUser(baseUrl, {
      name: "Other User",
      email: "tel-other@example.com",
      handle: "tel-other",
    });

    const pubId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Public Telemetry Target",
      visibility: "public",
      durationSeconds: 300,
    });
    const privId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Private Video",
      visibility: "private",
    });

    const db = await getDb();
    await db.insert(videos).values([
      {
        publicId: "tel-blocked",
        userId: creator.userId,
        title: "Blocked",
        videoUrl: "/api/media/video/tel-blocked",
        visibility: "public",
        status: "blocked",
        durationSeconds: 60,
      },
      {
        publicId: "tel-proc",
        userId: creator.userId,
        title: "Processing",
        videoUrl: "/api/media/video/tel-proc",
        visibility: "public",
        status: "processing",
        durationSeconds: 60,
      },
    ]);

    // Inaccessible videos cannot start sessions
    for (const badId of [privId, "tel-blocked", "tel-proc"]) {
      const badStart = await trpcCall(baseUrl, "analytics.startPlaybackSession", {
        cookie: otherUser.cookie,
        input: { publicId: badId },
      });
      expect(badStart.status).toBe(403);
    }

    // Anonymous playback session works without storing viewer PII
    const anonStart = await trpcCall(baseUrl, "analytics.startPlaybackSession", {
      input: { publicId: pubId },
    });
    expect(anonStart.status).toBe(200);
    expect(anonStart.body.result.data.json.sessionToken).toMatch(/^pb_/);

    // Direct core checks with deterministic wall-clock timestamps across UTC rollover
    const [pubRow] = await db.select().from(videos).where(eq(videos.publicId, pubId)).limit(1);
    const t0 = Date.parse("2026-12-14T23:59:45.000Z");
    const sess = await startPlaybackSession(pubId, null, "127.0.0.1", t0);

    // Too soon (< 5s): throttled
    const tooSoon = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: 1, playbackState: "playing", positionSeconds: 2 },
      null,
      "127.0.0.1",
      t0 + 2_000
    );
    expect(tooSoon).toMatchObject({ accepted: false, creditedSeconds: 0, reason: "throttled" });

    // Non-playing state: seq=2 accepted with 0 credited seconds (and resets active counter)
    const paused = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: 2, playbackState: "paused", positionSeconds: 2 },
      null,
      "127.0.0.1",
      t0 + 5_000 // 23:59:50Z
    );
    expect(paused).toMatchObject({ accepted: true, creditedSeconds: 0, reason: "non_playing_state" });

    // Duplicate/replayed seq <= 2 rejected
    const replay = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: 2, playbackState: "playing", positionSeconds: 10 },
      null,
      "127.0.0.1",
      t0 + 20_000
    );
    expect(replay).toMatchObject({
      accepted: false,
      creditedSeconds: 0,
      reason: "duplicate_or_out_of_order_seq",
    });

    // Different client IP cannot hijack session token
    const hijacked = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: 3, playbackState: "playing", positionSeconds: 20 },
      null,
      "198.51.100.7",
      t0 + 20_000
    );
    expect(hijacked).toMatchObject({ accepted: false, creditedSeconds: 0, reason: "client_mismatch" });

    // 60s elapsed after pause -> clamped to MAX_INTERVAL_CREDIT_SECONDS (20s) on UTC 2026-12-15!
    const validAfterPause = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: 3, playbackState: "playing", positionSeconds: 20 },
      null,
      "127.0.0.1",
      t0 + 65_000 // 2026-12-15T00:00:50.000Z
    );
    expect(validAfterPause).toMatchObject({
      accepted: true,
      creditedSeconds: MAX_INTERVAL_CREDIT_SECONDS,
      dayKey: "2026-12-15",
      reason: "credited",
    });

    const [dayMetric] = await db
      .select()
      .from(videoDailyMetrics)
      .where(eq(videoDailyMetrics.videoId, pubRow!.id));
    expect(dayMetric).toMatchObject({
      dayKey: "2026-12-15",
      watchSeconds: MAX_INTERVAL_CREDIT_SECONDS,
    });
  });

  it("prevents concurrent Promise.all heartbeats from bypassing gap or budget and recovers safely after DB failure", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Concurrency Creator",
      email: "conc-c1@example.com",
      handle: "conc-c1",
    });
    const publicId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Concurrency Target",
      durationSeconds: 30, // maxSessionCreditSec = max(180, 30 * 2) = 180
    });

    const t0 = Date.parse("2025-06-01T12:00:00.000Z");
    const sess = await startPlaybackSession(publicId, null, "127.0.0.1", t0);

    // 1 & 2. Concurrent burst for the same session token: at most 1 succeeds and respects gap/ceiling
    const burst = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        recordPlaybackHeartbeat(
          {
            sessionToken: sess.sessionToken,
            seq: idx + 1,
            playbackState: "playing",
            positionSeconds: 15,
          },
          null,
          "127.0.0.1",
          t0 + 15_000
        )
      )
    );

    const creditedResponses = burst.filter((r) => r.creditedSeconds > 0);
    const throttledResponses = burst.filter((r) => r.reason === "throttled");
    expect(creditedResponses).toHaveLength(1);
    expect(creditedResponses[0]?.creditedSeconds).toBe(15);
    expect(throttledResponses.length).toBeGreaterThanOrEqual(9);

    // Total persisted watch time is strictly 15s (never 10 * 15s = 150s)
    const db = await getDb();
    const [videoRow] = await db.select().from(videos).where(eq(videos.publicId, publicId)).limit(1);
    const [metricAfterBurst] = await db
      .select()
      .from(videoDailyMetrics)
      .where(eq(videoDailyMetrics.videoId, videoRow!.id));
    expect(metricAfterBurst?.watchSeconds).toBe(15);

    // 3. Database failure rollback: counters and lock must recover cleanly
    const blockerFile = path.join(tmpDir, "db-blocker-file");
    fs.writeFileSync(blockerFile, "not-a-directory");
    const realDbPath = path.join(tmpDir, "mytube.db");
    closeDb();
    vi.stubEnv("DATABASE_URL", path.join(blockerFile, "cannot-create.db"));

    await expect(
      recordPlaybackHeartbeat(
        { sessionToken: sess.sessionToken, seq: 20, playbackState: "playing", positionSeconds: 30 },
        null,
        "127.0.0.1",
        t0 + 30_000
      )
    ).rejects.toThrow();

    // Restore valid DB and retry with the EXACT SAME seq=20: must succeed (no stuck lock, no seq bump)
    vi.stubEnv("DATABASE_URL", realDbPath);
    const retryAfterDbRestore = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: 20, playbackState: "playing", positionSeconds: 30 },
      null,
      "127.0.0.1",
      t0 + 30_000
    );
    expect(retryAfterDbRestore).toMatchObject({
      accepted: true,
      creditedSeconds: 15,
      totalSessionCreditedSeconds: 30,
      reason: "credited",
    });

    // 6. Exhaust remaining session credit budget (180s total for 30s video -> 150s more)
    let curTime = t0 + 30_000;
    let seq = 20;
    while (curTime < t0 + 30_000 + 20 * 15_000) {
      curTime += 15_000;
      seq += 1;
      const res = await recordPlaybackHeartbeat(
        { sessionToken: sess.sessionToken, seq, playbackState: "playing", positionSeconds: 30 },
        null,
        "127.0.0.1",
        curTime
      );
      if (res.reason === "session_cap_reached") {
        expect(res.creditedSeconds).toBe(0);
        expect(res.totalSessionCreditedSeconds).toBe(180);
        break;
      }
    }
    const overCap = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: seq + 1, playbackState: "playing", positionSeconds: 30 },
      null,
      "127.0.0.1",
      curTime + 15_000
    );
    expect(overCap).toMatchObject({
      accepted: true,
      creditedSeconds: 0,
      totalSessionCreditedSeconds: 180,
      reason: "session_cap_reached",
    });
  });

  it("enforces session TTL expiration, FIFO max-capacity eviction, and invalid token handling", async () => {
    const creator = await registerUser(baseUrl, {
      name: "TTL Creator",
      email: "ttl-c1@example.com",
      handle: "ttl-c1",
    });
    const publicId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "TTL & Eviction Target",
    });

    const t0 = Date.parse("2025-06-02T10:00:00.000Z");
    const sess = await startPlaybackSession(publicId, null, "127.0.0.1", t0);

    // 4. Expired session (>= SESSION_TTL_MS elapsed) is rejected and deleted
    const expiredRes = await recordPlaybackHeartbeat(
      { sessionToken: sess.sessionToken, seq: 1, playbackState: "playing", positionSeconds: 15 },
      null,
      "127.0.0.1",
      t0 + SESSION_TTL_MS + 1
    );
    expect(expiredRes).toMatchObject({
      accepted: false,
      creditedSeconds: 0,
      reason: "invalid_or_expired_session",
    });

    // Invalid / unknown token (e.g. post-restart) is rejected cleanly
    const unknownRes = await recordPlaybackHeartbeat(
      { sessionToken: "pb_nonexistent_token_12345", seq: 1, playbackState: "playing" },
      null,
      "127.0.0.1",
      t0 + 15_000
    );
    expect(unknownRes).toMatchObject({
      accepted: false,
      creditedSeconds: 0,
      reason: "invalid_or_expired_session",
    });

    // 5. FIFO eviction when MAX_ACTIVE_SESSIONS is reached
    const oldest = await startPlaybackSession(publicId, null, "127.0.0.1", t0);
    for (let i = 1; i <= MAX_ACTIVE_SESSIONS; i += 1) {
      await startPlaybackSession(publicId, null, `10.0.${Math.floor(i / 250)}.${i % 250}`, t0);
    }
    expect(getActivePlaybackSessionCount()).toBeLessThanOrEqual(MAX_ACTIVE_SESSIONS);

    const evictedRes = await recordPlaybackHeartbeat(
      { sessionToken: oldest.sessionToken, seq: 1, playbackState: "playing", positionSeconds: 15 },
      null,
      "127.0.0.1",
      t0 + 15_000
    );
    expect(evictedRes).toMatchObject({
      accepted: false,
      creditedSeconds: 0,
      reason: "invalid_or_expired_session",
    });
  });

  it("recovers client telemetry from expired/evicted sessions without infinite loops and stops on video errors", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-03T12:00:00.000Z"));

    try {
      let startCalls = 0;
      const sentHeartbeats: Array<{ sessionToken: string; seq: number }> = [];

      const ctrl = new PlaybackTelemetryController({
        intervalMs: 15_000,
        maxRecoveryAttempts: 2,
        startSession: async () => {
          startCalls += 1;
          return { sessionToken: `tok_${startCalls}`, heartbeatIntervalSeconds: 15 };
        },
        sendHeartbeat: async (payload) => {
          sentHeartbeats.push({ sessionToken: payload.sessionToken, seq: payload.seq });
          if (payload.sessionToken === "tok_1") {
            return { accepted: false, creditedSeconds: 0, reason: "invalid_or_expired_session" };
          }
          return { accepted: true, creditedSeconds: 15, reason: "credited" };
        },
      });

      // 7. Start playback -> tok_1 returns invalid_or_expired_session -> recovers with tok_2 & seq=1
      ctrl.setVideo("vid-recover");
      ctrl.setPlaying(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(startCalls).toBe(1);
      expect(ctrl.getSessionToken()).toBe("tok_1");

      await vi.advanceTimersByTimeAsync(15_000);
      expect(sentHeartbeats).toEqual([{ sessionToken: "tok_1", seq: 1 }]);
      // Recovery restarted session with tok_2 and reset seq to 0
      expect(startCalls).toBe(2);
      expect(ctrl.getSessionToken()).toBe("tok_2");
      expect(ctrl.getSeq()).toBe(0);

      await vi.advanceTimersByTimeAsync(15_000);
      expect(sentHeartbeats).toEqual([
        { sessionToken: "tok_1", seq: 1 },
        { sessionToken: "tok_2", seq: 1 },
      ]);

      // 8. Video error stops telemetry immediately and leaves no active timer
      ctrl.handleError();
      expect(ctrl.hasActiveTimer()).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sentHeartbeats).toHaveLength(2);

      // Avoid infinite recovery loop when server keeps rejecting all tokens
      let failStarts = 0;
      let failHeartbeats = 0;
      const loopCtrl = new PlaybackTelemetryController({
        intervalMs: 15_000,
        maxRecoveryAttempts: 2,
        startSession: async () => {
          failStarts += 1;
          return { sessionToken: `dead_${failStarts}`, heartbeatIntervalSeconds: 15 };
        },
        sendHeartbeat: async () => {
          failHeartbeats += 1;
          return { accepted: false, creditedSeconds: 0, reason: "invalid_or_expired_session" };
        },
      });

      loopCtrl.setVideo("vid-loop");
      loopCtrl.setPlaying(true);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(15_000); // fail #1 -> recovery #1
      await vi.advanceTimersByTimeAsync(15_000); // fail #2 -> recovery #2
      await vi.advanceTimersByTimeAsync(15_000); // fail #3 -> recovery cap reached, stops!
      await vi.advanceTimersByTimeAsync(60_000);
      expect(failHeartbeats).toBe(3);
      expect(failStarts).toBe(3);

      ctrl.dispose();
      loopCtrl.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("enforces video analytics ownership, handles private/blocked/processing owner views, and avoids metadata leakage", async () => {
    const unauthPerf = await trpcCall(baseUrl, "analytics.getVideoPerformance", {
      method: "GET",
      input: { publicId: "any-vid" },
    });
    expect(unauthPerf.status).toBe(401);

    const unauthCompare = await trpcCall(baseUrl, "analytics.compareVideos", {
      method: "GET",
      input: { publicIds: ["any-vid"] },
    });
    expect(unauthCompare.status).toBe(401);

    const alice = await registerUser(baseUrl, {
      name: "Alice C2",
      email: "alice-c2-auth@example.com",
      handle: "alice-c2-auth",
    });
    const bob = await registerUser(baseUrl, {
      name: "Bob C2",
      email: "bob-c2-auth@example.com",
      handle: "bob-c2-auth",
    });

    const alicePublic = await uploadAndCreateVideo(baseUrl, alice.cookie, {
      title: "Alice Secret-Free Public",
      visibility: "public",
    });
    const alicePrivate = await uploadAndCreateVideo(baseUrl, alice.cookie, {
      title: "Alice Ultra Confidential Private Title",
      visibility: "private",
    });
    const bobPublic = await uploadAndCreateVideo(baseUrl, bob.cookie, {
      title: "Bob Secret Title XYZ",
      visibility: "public",
    });

    const db = await getDb();
    await db.insert(videos).values([
      {
        publicId: "alice-blocked-c2",
        userId: alice.userId,
        title: "Alice Blocked Video",
        videoUrl: "/api/media/video/alice-blocked-c2",
        visibility: "public",
        status: "blocked",
        durationSeconds: 90,
      },
      {
        publicId: "alice-proc-c2",
        userId: alice.userId,
        title: "Alice Processing Video",
        videoUrl: "/api/media/video/alice-proc-c2",
        visibility: "public",
        status: "processing",
        durationSeconds: 90,
      },
    ]);

    // Missing video returns 404
    const missing = await trpcCall(baseUrl, "analytics.getVideoPerformance", {
      method: "GET",
      cookie: alice.cookie,
      input: { publicId: "nonexistent-c2" },
    });
    expect(missing.status).toBe(404);

    // Bob cannot view Alice's public, private, blocked, or processing video analytics, and no title leaks
    for (const targetId of [alicePublic, alicePrivate, "alice-blocked-c2", "alice-proc-c2"]) {
      const res = await trpcCall(baseUrl, "analytics.getVideoPerformance", {
        method: "GET",
        cookie: bob.cookie,
        input: { publicId: targetId },
      });
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain("Alice");
    }

    // Cross-owner comparison rejects entire batch without returning partial results or foreign title
    const crossCompare = await trpcCall(baseUrl, "analytics.compareVideos", {
      method: "GET",
      cookie: alice.cookie,
      input: { publicIds: [alicePublic, bobPublic] },
    });
    expect(crossCompare.status).toBe(403);
    expect(JSON.stringify(crossCompare.body)).not.toContain("Bob Secret Title XYZ");
    expect(JSON.stringify(crossCompare.body)).not.toContain("Alice Secret-Free Public");

    // Alice CAN inspect her own private, blocked, and processing videos
    for (const ownId of [alicePrivate, "alice-blocked-c2", "alice-proc-c2"]) {
      const ownRes = await trpcCall(baseUrl, "analytics.getVideoPerformance", {
        method: "GET",
        cookie: alice.cookie,
        input: { publicId: ownId },
      });
      expect(ownRes.status).toBe(200);
      expect(ownRes.body.result.data.json.video.publicId).toBe(ownId);
    }
  });

  it("computes exact legacy vs tracked averages, safe ratios, top-level/reply split, and zero-view nulls", async () => {
    expect(computeSafeRatio(10, 200)).toBe(0.05);
    expect(computeSafeRatio(5, 0)).toBeNull();
    expect(computeSafeRatio(0, 0)).toBeNull();
    expect(computeSafeRatio(Number.NaN, 10)).toBeNull();
    expect(computeAvgTrackedWatchSeconds(120, 4)).toBe(30);
    expect(computeAvgTrackedWatchSeconds(120, 0)).toBeNull();
    // Replays can yield average tracked watch time exceeding video duration
    expect(computeAvgTrackedWatchSeconds(400, 2)).toBe(200);

    const creator = await registerUser(baseUrl, {
      name: "Metrics Creator",
      email: "metrics-c2@example.com",
      handle: "metrics-c2",
    });
    const fans = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        registerUser(baseUrl, {
          name: `Fan ${idx + 1}`,
          email: `fan-c2-${idx + 1}@example.com`,
          handle: `fan-c2-${idx + 1}`,
        })
      )
    );

    const legacyVid = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Legacy Metrics Video",
      durationSeconds: 60,
    });
    const zeroVid = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Zero Activity Video",
      durationSeconds: 120,
    });

    const db = await getDb();
    const [legacyRow] = await db
      .select()
      .from(videos)
      .where(eq(videos.publicId, legacyVid))
      .limit(1);

    const anchorNow = new Date("2025-10-20T12:00:00.000Z");
    const todayKey = toUtcDayKey(anchorNow); // 2025-10-20
    const twoDaysAgoKey = addUtcDays(todayKey, -2); // 2025-10-18
    const fortyDaysAgoKey = addUtcDays(todayKey, -40); // 2025-09-10 (outside 30d, inside 90d)

    // 200 lifetime views (196 legacy + 4 tracked post-C1)
    await db
      .update(videos)
      .set({ viewsCount: 200, createdAt: new Date(`${fortyDaysAgoKey}T08:00:00.000Z`) })
      .where(eq(videos.id, legacyRow!.id));

    await db.insert(videoDailyMetrics).values([
      {
        videoId: legacyRow!.id,
        dayKey: addUtcDays(todayKey, -10),
        viewsCount: 2,
        watchSeconds: 50,
        updatedAt: anchorNow,
      },
      {
        videoId: legacyRow!.id,
        dayKey: todayKey,
        viewsCount: 2,
        watchSeconds: 70,
        updatedAt: anchorNow,
      },
    ]);

    const oldDate = new Date(`${fortyDaysAgoKey}T12:00:00.000Z`);
    const recentDate = new Date(`${twoDaysAgoKey}T12:00:00.000Z`);

    // 10 lifetime likes: 8 outside 30d, 2 inside 30d
    await db.insert(videoLikes).values(
      fans.map((f, idx) => ({
        userId: f.userId,
        videoId: legacyRow!.id,
        value: 1,
        createdAt: idx < 8 ? oldDate : recentDate,
      }))
    );

    // 5 lifetime comments (3 top-level, 2 replies): 1 old + 4 in 30d
    const [topOld] = await db
      .insert(comments)
      .values({
        videoId: legacyRow!.id,
        userId: fans[0]!.userId,
        body: "Old top-level",
        createdAt: oldDate,
        updatedAt: oldDate,
      })
      .returning();
    const [topRecent1] = await db
      .insert(comments)
      .values({
        videoId: legacyRow!.id,
        userId: fans[1]!.userId,
        body: "Recent top-level 1",
        createdAt: recentDate,
        updatedAt: recentDate,
      })
      .returning();
    await db.insert(comments).values([
      {
        videoId: legacyRow!.id,
        userId: fans[2]!.userId,
        body: "Recent top-level 2",
        createdAt: recentDate,
        updatedAt: recentDate,
      },
      {
        videoId: legacyRow!.id,
        userId: fans[3]!.userId,
        parentId: topOld!.id,
        body: "Recent reply 1",
        createdAt: recentDate,
        updatedAt: recentDate,
      },
      {
        videoId: legacyRow!.id,
        userId: fans[4]!.userId,
        parentId: topRecent1!.id,
        body: "Recent reply 2",
        createdAt: recentDate,
        updatedAt: recentDate,
      },
    ]);

    const perf30 = await getVideoPerformance(
      creator.userId,
      legacyVid,
      { range: "30d", granularity: "day" },
      anchorNow
    );

    expect(perf30.lifetime).toEqual({
      views: 200,
      likes: 10,
      comments: 5,
      topLevelComments: 3,
      replyComments: 2,
      trackedViews: 4,
      trackedWatchSeconds: 120,
      avgWatchSecondsPerTrackedView: 30, // 120 / 4, NEVER 120 / 200
      likeToViewRatio: 0.05, // 10 / 200
      commentToViewRatio: 0.025, // 5 / 200
    });
    expect(perf30.inRange).toEqual({
      views: 4,
      watchSeconds: 120,
      likes: 2,
      comments: 4,
      avgWatchSecondsPerTrackedView: 30,
      likeToViewRatio: 0.5, // 2 / 4 tracked views
      commentToViewRatio: 1, // 4 / 4 tracked views
    });
    expect(perf30.series).toHaveLength(30);

    // Zero-view video returns null ratios/averages without NaN or Infinity
    const zeroPerf = await getVideoPerformance(
      creator.userId,
      zeroVid,
      { range: "7d", granularity: "day" },
      anchorNow
    );
    expect(zeroPerf.trackingStartDayKey).toBeNull();
    expect(zeroPerf.lifetime.avgWatchSecondsPerTrackedView).toBeNull();
    expect(zeroPerf.lifetime.likeToViewRatio).toBeNull();
    expect(zeroPerf.lifetime.commentToViewRatio).toBeNull();
    expect(zeroPerf.inRange.avgWatchSecondsPerTrackedView).toBeNull();
    expect(zeroPerf.inRange.likeToViewRatio).toBeNull();
    expect(zeroPerf.inRange.commentToViewRatio).toBeNull();
    expect(zeroPerf.series).toHaveLength(7);
  });

  it("supports range boundaries, UTC midnight grouping, 730-day all-time cap, video comparisons, and invalid input checks", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Compare Creator",
      email: "compare-c2@example.com",
      handle: "compare-c2",
    });

    const vidIds: string[] = [];
    for (let i = 1; i <= 6; i += 1) {
      vidIds.push(
        await uploadAndCreateVideo(baseUrl, creator.cookie, {
          title: `Compare Video ${i}`,
          durationSeconds: 120,
        })
      );
    }

    // Invalid inputs on compareVideos
    const emptyIdsRes = await trpcCall(baseUrl, "analytics.compareVideos", {
      method: "GET",
      cookie: creator.cookie,
      input: { publicIds: [] },
    });
    expect(emptyIdsRes.status).toBe(400);

    const tooManyIdsRes = await trpcCall(baseUrl, "analytics.compareVideos", {
      method: "GET",
      cookie: creator.cookie,
      input: { publicIds: vidIds }, // 6 items > max 5
    });
    expect(tooManyIdsRes.status).toBe(400);

    const badRangeRes = await trpcCall(baseUrl, "analytics.getVideoPerformance", {
      method: "GET",
      cookie: creator.cookie,
      input: { publicId: vidIds[0], range: "365d" },
    });
    expect(badRangeRes.status).toBe(400);

    const db = await getDb();
    const rows = await db
      .select()
      .from(videos)
      .where(eq(videos.userId, creator.userId));
    const idMap = new Map(rows.map((r) => [r.publicId, r.id]));

    const anchorNow = new Date("2025-12-15T12:00:00.000Z");
    const todayKey = toUtcDayKey(anchorNow); // 2025-12-15
    const yesterdayKey = addUtcDays(todayKey, -1); // 2025-12-14

    // UTC midnight split on video 1 via likes & daily metrics
    await db.insert(videoDailyMetrics).values([
      {
        videoId: idMap.get(vidIds[0]!)!,
        dayKey: yesterdayKey,
        viewsCount: 3,
        watchSeconds: 90,
        updatedAt: anchorNow,
      },
      {
        videoId: idMap.get(vidIds[0]!)!,
        dayKey: todayKey,
        viewsCount: 5,
        watchSeconds: 150,
        updatedAt: anchorNow,
      },
      {
        videoId: idMap.get(vidIds[1]!)!,
        dayKey: todayKey,
        viewsCount: 2,
        watchSeconds: 60,
        updatedAt: anchorNow,
      },
    ]);

    await db.insert(videoLikes).values([
      {
        userId: creator.userId,
        videoId: idMap.get(vidIds[0]!)!,
        value: 1,
        createdAt: new Date("2025-12-14T23:59:59.000Z"),
      },
      {
        userId: creator.userId,
        videoId: idMap.get(vidIds[1]!)!,
        value: 1,
        createdAt: new Date("2025-12-15T00:00:00.000Z"),
      },
    ]);

    // Compare 5 videos including duplicate publicId & empty video (vidIds[4] has 0 activity)
    const fiveCompare = await compareVideos(
      creator.userId,
      [vidIds[0]!, vidIds[0]!, vidIds[1]!, vidIds[2]!, vidIds[4]!],
      { range: "7d", granularity: "day" },
      anchorNow
    );
    expect(fiveCompare.videos).toHaveLength(4); // deduplicated cleanly
    expect(fiveCompare.series).toHaveLength(7);

    const ptYesterday = fiveCompare.series.find((p) => p.bucketKey === yesterdayKey);
    const ptToday = fiveCompare.series.find((p) => p.bucketKey === todayKey);
    expect(ptYesterday?.byVideo[vidIds[0]!]).toEqual({
      views: 3,
      watchSeconds: 90,
      likes: 1,
      comments: 0,
    });
    expect(ptToday?.byVideo[vidIds[0]!]).toEqual({
      views: 5,
      watchSeconds: 150,
      likes: 0,
      comments: 0,
    });
    expect(ptToday?.byVideo[vidIds[1]!]).toEqual({
      views: 2,
      watchSeconds: 60,
      likes: 1,
      comments: 0,
    });
    // Empty video aligns on identical zero-filled buckets
    expect(ptToday?.byVideo[vidIds[4]!]).toEqual({
      views: 0,
      watchSeconds: 0,
      likes: 0,
      comments: 0,
    });

    // Weekly granularity across 90d
    const weekly90 = await compareVideos(
      creator.userId,
      vidIds.slice(0, 5),
      { range: "90d", granularity: "week" },
      anchorNow
    );
    expect(weekly90.videos).toHaveLength(5);
    expect(weekly90.series.length).toBeGreaterThanOrEqual(13);

    // 730-day cap when video createdAt is 4 years old under range="all"
    const veryOldDate = new Date("2021-01-01T00:00:00.000Z");
    await db
      .update(videos)
      .set({ createdAt: veryOldDate })
      .where(eq(videos.id, idMap.get(vidIds[0]!)!));

    const allPerf = await getVideoPerformance(
      creator.userId,
      vidIds[0]!,
      { range: "all", granularity: "day" },
      anchorNow
    );
    expect(allPerf.startDayKey).toBe(addUtcDays(todayKey, -MAX_ALL_TIME_DAYS));
    expect(allPerf.series).toHaveLength(MAX_ALL_TIME_DAYS + 1);

    const allCompare = await compareVideos(
      creator.userId,
      [vidIds[0]!, vidIds[1]!],
      { range: "all", granularity: "day" },
      anchorNow
    );
    expect(allCompare.startDayKey).toBe(addUtcDays(todayKey, -MAX_ALL_TIME_DAYS));
    expect(allCompare.series).toHaveLength(MAX_ALL_TIME_DAYS + 1);
  });

  it("enforces per-user rate limiting on analytics.compareVideos with independent user buckets", async () => {
    const userA = await registerUser(baseUrl, {
      name: "Rate Limit A",
      email: "ratelimit-c2-a@example.com",
      handle: "ratelimit-c2-a",
    });
    const userB = await registerUser(baseUrl, {
      name: "Rate Limit B",
      email: "ratelimit-c2-b@example.com",
      handle: "ratelimit-c2-b",
    });

    const vidA = await uploadAndCreateVideo(baseUrl, userA.cookie, {
      title: "Rate Video A",
      durationSeconds: 45,
    });
    const vidB = await uploadAndCreateVideo(baseUrl, userB.cookie, {
      title: "Rate Video B",
      durationSeconds: 45,
    });

    // 60 permitted requests within the 60-second window for userA
    for (let i = 0; i < 60; i += 1) {
      const res = await trpcCall(baseUrl, "analytics.compareVideos", {
        method: "GET",
        cookie: userA.cookie,
        input: { publicIds: [vidA] },
      });
      expect(res.status).toBe(200);
    }

    // 61st request for userA is rejected with TOO_MANY_REQUESTS (HTTP 429)
    const throttled = await trpcCall(baseUrl, "analytics.compareVideos", {
      method: "GET",
      cookie: userA.cookie,
      input: { publicIds: [vidA] },
    });
    expect(throttled.status).toBe(429);
    expect(throttled.body?.error?.json?.data?.code).toBe("TOO_MANY_REQUESTS");

    // userB on the same host/IP has an independent per-user bucket and still succeeds
    const userBRes = await trpcCall(baseUrl, "analytics.compareVideos", {
      method: "GET",
      cookie: userB.cookie,
      input: { publicIds: [vidB] },
    });
    expect(userBRes.status).toBe(200);
    expect(userBRes.body.result.data.json.videos).toHaveLength(1);
  });
});
