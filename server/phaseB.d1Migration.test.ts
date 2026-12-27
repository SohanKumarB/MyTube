import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnyD1Database } from "drizzle-orm/d1";
import { DrizzleQueryError } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import {
  addVideoToPlaylist,
  createPlaylist,
  getPlaylistDetail,
  listUserPlaylists,
  listWatchHistory,
  listWatchLater,
  recordWatchHistory,
  saveToWatchLater,
} from "./activityDb";
import { getCreatorOverview } from "./analyticsDb";
import {
  createChannelForUser,
  createVideoWithClaimedUploads,
  getUserByOpenId,
  listCategories,
  recordPendingUpload,
  upsertUser,
} from "./dbCore";
import { getUniqueConstraintField, isSqliteUniqueError, runWithDbHandle } from "./dbAdapter";
import { createD1DbHandle } from "./dbD1";
import { searchPublicTranscriptsPaginated, searchSingleVideoTranscriptCues } from "./aiDb";
import { claimAdminReport, getAdminReportById, submitVideoReport, updateAdminReportStatus } from "./reportDb";
import { upsertCreatorTranscript } from "./transcriptDb";

type TestD1Database = AnyD1Database & {
  prepare(query: string): {
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    bind(...values: unknown[]): unknown;
  };
};

interface TestEnv {
  DB: TestD1Database;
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

async function createD1TestUser(input: {
  openId: string;
  name: string;
  email: string;
  role?: "user" | "admin";
}) {
  await upsertUser({
    openId: input.openId,
    name: input.name,
    email: input.email,
    loginMethod: "local",
    ...(input.role ? { role: input.role } : {}),
  });
  const created = await getUserByOpenId(input.openId);
  if (!created) {
    throw new Error(`Failed to reload D1 user ${input.openId}`);
  }
  return created;
}

describe("Phase B — Cloudflare D1 Migrations, Adapter & FTS5 Integration", () => {
  let proxy: PlatformProxy<TestEnv>;
  let tempXdgDir: string;
  let previousXdgConfigHome: string | undefined;

  beforeAll(async () => {
    tempXdgDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-d1-test-"));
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

  it("applies all 12 D1 migrations including FTS5 tables and category seeds", async () => {
    const handle = createD1DbHandle(proxy.env.DB);

    await runWithDbHandle(handle, async () => {
      const tables = await handle.raw.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC"
      );
      const tableNames = tables.map((t) => t.name);

      expect(tableNames).toEqual(
        expect.arrayContaining([
          "users",
          "sessions",
          "channels",
          "videos",
          "playlists",
          "playlist_items",
          "watch_history",
          "video_reports",
          "moderation_audit_logs",
          "video_transcripts",
          "video_transcript_segments",
          "video_ai_artifacts",
          "video_ai_jobs",
          "video_transcript_fts",
          "video_transcript_segment_fts",
        ])
      );

      const categories = await listCategories();
      expect(categories.length).toBeGreaterThanOrEqual(8);
    });
  });

  it("executes core CRUD, unique constraints, playlists, watch later, and watch history via D1", async () => {
    const handle = createD1DbHandle(proxy.env.DB);

    await runWithDbHandle(handle, async () => {
      const creator = await createD1TestUser({
        openId: "d1-creator-1",
        name: "D1 Creator",
        email: "creator@d1.test",
      });

      const channel = await createChannelForUser(creator.id, {
        handle: "d1channel",
        displayName: "D1 Channel",
        bio: "Testing on Cloudflare D1",
      });
      expect(channel.handle).toBe("d1channel");

      const otherUser = await createD1TestUser({
        openId: "d1-viewer-1",
        name: "D1 Viewer",
        email: "viewer@d1.test",
      });

      await expect(
        createChannelForUser(otherUser.id, {
          handle: "d1channel",
          displayName: "Duplicate Handle",
        })
      ).rejects.toThrow("HANDLE_TAKEN");

      await recordPendingUpload({
        storageKey: "videos/d1vid0000001.mp4",
        userId: creator.id,
        kind: "video",
        bucket: "videos",
        mimeType: "video/mp4",
        fileSizeBytes: 1024,
      });

      const video = await createVideoWithClaimedUploads({
        user: creator,
        categoryId: null,
        title: "Cloudflare D1 Walkthrough",
        description: "Running MyTube on D1",
        visibility: "public",
        durationSeconds: 300,
        videoStorageKey: "videos/d1vid0000001.mp4",
        verifiedMimeType: "video/mp4",
        verifiedFileSizeBytes: 1024,
      });

      const playlist = await createPlaylist(otherUser, {
        title: "Cloud Study List",
        description: "D1 playlist test",
        visibility: "private",
      });

      await addVideoToPlaylist(playlist.publicId, video.publicId, otherUser);
      const playlistDetail = await getPlaylistDetail(playlist.publicId, otherUser);
      expect(playlistDetail.items).toHaveLength(1);
      expect(playlistDetail.items[0]?.video.publicId).toBe(video.publicId);

      const wl = await saveToWatchLater(otherUser, video.publicId);
      expect(wl.saved).toBe(true);
      const wlRows = await listWatchLater(otherUser);
      expect(wlRows.items).toHaveLength(1);

      await recordWatchHistory(otherUser, video.publicId, 75);
      const historyRows = await listWatchHistory(otherUser);
      expect(historyRows.items[0]?.progressSeconds).toBe(75);
    });
  });

  it("batches >15 transcript cues cleanly under D1 parameter limits and powers FTS5 search", async () => {
    const handle = createD1DbHandle(proxy.env.DB);

    await runWithDbHandle(handle, async () => {
      const creator = await createD1TestUser({
        openId: "d1-transcript-author",
        name: "Transcript Author",
        email: "transcripts@d1.test",
      });
      await createChannelForUser(creator.id, {
        handle: "d1transcripts",
        displayName: "D1 Transcripts",
      });

      await recordPendingUpload({
        storageKey: "videos/d1fts0000001.mp4",
        userId: creator.id,
        kind: "video",
        bucket: "videos",
        mimeType: "video/mp4",
        fileSizeBytes: 2048,
      });

      const video = await createVideoWithClaimedUploads({
        user: creator,
        categoryId: null,
        title: "Distributed SQLite Architecture",
        description: "Batch transcript FTS test",
        visibility: "public",
        durationSeconds: 300,
        videoStorageKey: "videos/d1fts0000001.mp4",
        verifiedMimeType: "video/mp4",
        verifiedFileSizeBytes: 2048,
      });

      // Build 25 VTT cues (> SEGMENT_INSERT_BATCH_SIZE=15) to verify multi-batch execution under D1
      const cues: string[] = ["WEBVTT", ""];
      for (let i = 0; i < 25; i += 1) {
        const startSec = i * 5;
        const endSec = startSec + 4;
        const fmt = (sec: number) => {
          const m = String(Math.floor(sec / 60)).padStart(2, "0");
          const s = String(sec % 60).padStart(2, "0");
          return `00:${m}:${s}.000`;
        };
        const phrase =
          i === 0
            ? "Introductory microsecond telemetry calibration overview."
            : i === 22
              ? "Deep dive on hypermedia worker orchestration."
              : `Routine narration segment number ${i}.`;
        cues.push(`${fmt(startSec)} --> ${fmt(endSec)}`);
        cues.push(phrase);
        cues.push("");
      }

      const saved = await upsertCreatorTranscript(creator, {
        publicId: video.publicId,
        format: "vtt",
        content: cues.join("\n"),
        language: "en",
        allowExternalAi: true,
      });

      expect(saved.unchanged).toBe(false);
      expect(saved.transcript.cueCount).toBe(25);

      const zeroTimestampHits = await searchPublicTranscriptsPaginated("microsecond calibration");
      expect(zeroTimestampHits.items).toHaveLength(1);
      expect(zeroTimestampHits.items[0]?.videoPublicId).toBe(video.publicId);
      expect(zeroTimestampHits.items[0]?.matchedStartSeconds).toBe(0);

      const inVideoHits = await searchSingleVideoTranscriptCues(
        video.publicId,
        "hypermedia orchestration",
        null
      );
      expect(inVideoHits.hasTimestamps).toBe(true);
      expect(inVideoHits.items).toHaveLength(1);
      expect(inVideoHits.items[0]?.cueIndex).toBe(22);
    });
  });

  it("handles atomic report creation, moderation claim with changes() = 1 guard, and resolution on D1", async () => {
    const handle = createD1DbHandle(proxy.env.DB);

    await runWithDbHandle(handle, async () => {
      const author = await createD1TestUser({
        openId: "d1-report-video-owner",
        name: "Report Owner",
        email: "reportowner@d1.test",
      });
      await createChannelForUser(author.id, {
        handle: "d1reportowner",
        displayName: "Report Owner Channel",
      });
      await recordPendingUpload({
        storageKey: "videos/d1rep0000001.mp4",
        userId: author.id,
        kind: "video",
        bucket: "videos",
        mimeType: "video/mp4",
        fileSizeBytes: 1024,
      });
      const reportedVideo = await createVideoWithClaimedUploads({
        user: author,
        categoryId: null,
        title: "Reported Video",
        visibility: "public",
        durationSeconds: 120,
        videoStorageKey: "videos/d1rep0000001.mp4",
        verifiedMimeType: "video/mp4",
        verifiedFileSizeBytes: 1024,
      });
      const modA = await createD1TestUser({
        openId: "d1-mod-a",
        name: "Mod A",
        email: "moda@d1.test",
        role: "admin",
      });
      const modB = await createD1TestUser({
        openId: "d1-mod-b",
        name: "Mod B",
        email: "modb@d1.test",
        role: "admin",
      });
      const reporter = await createD1TestUser({
        openId: "d1-reporter-1",
        name: "Reporter",
        email: "reporter@d1.test",
      });

      const created = await submitVideoReport(reportedVideo.publicId, reporter, {
        category: "spam_misleading",
        description: "Test report in D1",
      });
      expect(created.status).toBe("pending");

      const claimed = await claimAdminReport(created.publicId, modA.id);
      expect(claimed.status).toBe("reviewing");
      expect(claimed.assignedModeratorId).toBe(modA.id);

      await expect(claimAdminReport(created.publicId, modB.id)).rejects.toThrow(/claimed/i);

      const resolved = await updateAdminReportStatus(created.publicId, modA.id, {
        status: "resolved",
        resolutionNote: "Verified cleanly on D1.",
      });
      expect(resolved.status).toBe("resolved");

      const detail = await getAdminReportById(created.publicId);
      expect(detail.auditLogs).toHaveLength(3);
      expect(detail.auditLogs.map((l) => l.action)).toEqual([
        "report_created",
        "report_assigned",
        "report_resolved",
      ]);
    });
  });

  it("handles >100 video/playlist inArray chunking, DrizzleQueryError unwrapping, and atomic transcript conflict isolation on D1", async () => {
    const handle = createD1DbHandle(proxy.env.DB);

    // 1. DrizzleQueryError cause unwrapping & lowercase channels.userid field detection
    const wrappedChannelErr = new DrizzleQueryError(
      'insert into "channels" ("userId", "handle") values (?, ?)',
      [],
      Object.assign(new Error("UNIQUE constraint failed: channels.userId"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      })
    );
    expect(isSqliteUniqueError(wrappedChannelErr)).toBe(true);
    expect(getUniqueConstraintField(wrappedChannelErr)).toContain("channels.userid");

    await runWithDbHandle(handle, async () => {
      // 2. Empty creator overview + 110 creator videos (> D1 100-param limit) + 105 playlists
      const emptyUser = await createD1TestUser({
        openId: "d1-empty-analytics",
        name: "Empty Creator",
        email: "emptyanalytics@d1.test",
      });
      const emptyOverview = await getCreatorOverview(emptyUser.id, { range: "30d" });
      expect(emptyOverview.totalVideos).toBe(0);
      expect(emptyOverview.lifetime.views).toBe(0);

      const bigCreator = await createD1TestUser({
        openId: "d1-big-analytics",
        name: "Big Creator",
        email: "bigcreator@d1.test",
      });
      await createChannelForUser(bigCreator.id, {
        handle: "bigcreatorch",
        displayName: "Big Creator",
      });

      const nowMs = Date.now();
      const todayKey = new Date(nowMs).toISOString().slice(0, 10);
      const videoStmts = [];
      for (let i = 0; i < 110; i += 1) {
        videoStmts.push({
          sql: `INSERT INTO videos (publicId, userId, title, videoUrl, durationSeconds, visibility, status, viewsCount, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, 60, 'public', 'ready', 10, ?, ?)`,
          params: [`bigvid_${String(i).padStart(3, "0")}`, bigCreator.id, `Video ${i}`, `/api/media/video/bigvid_${i}`, nowMs, nowMs],
        });
      }
      await handle.raw.batch(videoStmts);

      const insertedVideos = await handle.raw.all<{ id: number }>(
        "SELECT id FROM videos WHERE userId = ? ORDER BY id ASC",
        [bigCreator.id]
      );
      expect(insertedVideos).toHaveLength(110);

      const metricStmts = [insertedVideos[0]!.id, insertedVideos[99]!.id, insertedVideos[109]!.id].map(
        (vid) => ({
          sql: `INSERT INTO video_daily_metrics (videoId, dayKey, viewsCount, watchSeconds, updatedAt)
                VALUES (?, ?, 5, 100, ?)`,
          params: [vid, todayKey, nowMs],
        })
      );
      await handle.raw.batch(metricStmts);

      const bigOverview = await getCreatorOverview(bigCreator.id, { range: "30d" });
      expect(bigOverview.totalVideos).toBe(110);
      expect(bigOverview.lifetime.views).toBe(1100);
      expect(bigOverview.lifetime.trackedViews).toBe(15);
      expect(bigOverview.lifetime.trackedWatchSeconds).toBe(300);

      // 105 playlists (> D1 100-param limit)
      const playlistStmts = [];
      for (let i = 0; i < 105; i += 1) {
        playlistStmts.push({
          sql: `INSERT INTO playlists (publicId, userId, title, visibility, isSystemWatchLater, createdAt, updatedAt)
                VALUES (?, ?, ?, 'public', 0, ?, ?)`,
          params: [`bigpl_${String(i).padStart(3, "0")}`, bigCreator.id, `Playlist ${i}`, nowMs, nowMs],
        });
      }
      await handle.raw.batch(playlistStmts);
      const userPlaylists = await listUserPlaylists(bigCreator.id);
      expect(userPlaylists).toHaveLength(105);

      // 3. Atomic transcript version conflict must NEVER commit overwritten segments or FTS5 data
      await recordPendingUpload({
        storageKey: "videos/d1race00001.mp4",
        userId: bigCreator.id,
        kind: "video",
        bucket: "videos",
        mimeType: "video/mp4",
        fileSizeBytes: 512,
      });
      const raceVideo = await createVideoWithClaimedUploads({
        user: bigCreator,
        categoryId: null,
        title: "Race Video",
        visibility: "public",
        durationSeconds: 120,
        videoStorageKey: "videos/d1race00001.mp4",
        verifiedMimeType: "video/mp4",
        verifiedFileSizeBytes: 512,
      });

      await upsertCreatorTranscript(bigCreator, {
        publicId: raceVideo.publicId,
        format: "vtt",
        content: "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nAlpha Baseline Token.\n",
      });

      // Concurrent updates racing from initial version 1: one wins, the other throws CONFLICT without corrupting winner state
      const results = await Promise.allSettled([
        upsertCreatorTranscript(bigCreator, {
          publicId: raceVideo.publicId,
          format: "vtt",
          content: "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nBetaWinnerFirstVersion.\n",
        }),
        upsertCreatorTranscript(bigCreator, {
          publicId: raceVideo.publicId,
          format: "vtt",
          content: "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nGammaLoserOverwrite.\n",
        }),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const dbTranscript = await handle.raw.get<{ id: number; fullText: string; version: number }>(
        "SELECT id, fullText, version FROM video_transcripts WHERE videoId = ?",
        [raceVideo.id]
      );
      const dbSegments = await handle.raw.all<{ text: string }>(
        "SELECT text FROM video_transcript_segments WHERE transcriptId = ?",
        [dbTranscript!.id]
      );
      const ftsDoc = await handle.raw.all<{ fullText: string }>(
        "SELECT fullText FROM video_transcript_fts WHERE videoId = ?",
        [raceVideo.id]
      );
      const ftsSeg = await handle.raw.all<{ text: string }>(
        "SELECT text FROM video_transcript_segment_fts WHERE videoId = ?",
        [raceVideo.id]
      );
      // Every layer must match the exact same winning transcript (no partial overwrite from the loser)
      expect(dbTranscript?.version).toBe(2);
      expect(dbSegments.map((s) => s.text)).toEqual([dbTranscript!.fullText]);
      expect(ftsDoc.map((f) => f.fullText)).toEqual([dbTranscript!.fullText]);
      expect(ftsSeg.map((s) => s.text)).toEqual([dbTranscript!.fullText]);
    });
  });
});
