import { COOKIE_NAME } from "@shared/const";
import { and, eq } from "drizzle-orm";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playlistItems, playlists, users, videos, watchHistory } from "../drizzle/schema";
import { mergeUniqueByKey } from "../client/src/lib/pagination";
import { createApp } from "./_core/index";
import { clearRateLimits } from "./_core/rateLimit";
import { closeDb, getDb } from "./db";

function makeSampleMp4(payload = "ACTIVITY-MP4-DATA"): Buffer {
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
  opts: { title: string; visibility?: "public" | "unlisted" | "private" }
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
      durationSeconds: 120,
      videoStorageKey: up.storageKey,
    },
  });
  return vid.body.result.data.json.publicId as string;
}

describe("Phase 4 Stage B: Playlists, Watch Later, & Watch History", () => {
  let tmpDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phase4b-"));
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

  it("supports playlist CRUD, item add/remove, duplicate handling, persistent reordering, and ownership/visibility controls", async () => {
    const alice = await registerUser(baseUrl, {
      name: "Alice Creator",
      email: "alice-pl@example.com",
      handle: "alice-pl",
    });
    const bob = await registerUser(baseUrl, {
      name: "Bob Viewer",
      email: "bob-pl@example.com",
      handle: "bob-pl",
    });

    const v1 = await uploadAndCreateVideo(baseUrl, alice.cookie, { title: "Lesson 1" });
    const v2 = await uploadAndCreateVideo(baseUrl, alice.cookie, { title: "Lesson 2" });
    const v3 = await uploadAndCreateVideo(baseUrl, alice.cookie, { title: "Lesson 3" });
    const alicePrivate = await uploadAndCreateVideo(baseUrl, alice.cookie, {
      title: "Alice Private Draft",
      visibility: "private",
    });

    // Create private playlist
    const created = await trpcCall(baseUrl, "playlist.create", {
      cookie: alice.cookie,
      input: {
        title: "Architecture Series",
        description: "Deep dives",
        visibility: "private",
      },
    });
    expect(created.status).toBe(200);
    const playlistId = created.body.result.data.json.publicId as string;

    // Private playlist cannot be viewed anonymously or by Bob
    const anonPrivate = await trpcCall(baseUrl, "playlist.getById", {
      method: "GET",
      input: { playlistPublicId: playlistId },
    });
    expect(anonPrivate.status).toBe(403);

    const bobPrivate = await trpcCall(baseUrl, "playlist.getById", {
      method: "GET",
      cookie: bob.cookie,
      input: { playlistPublicId: playlistId },
    });
    expect(bobPrivate.status).toBe(403);

    // Bob cannot edit, add to, reorder, or delete Alice's playlist
    const bobEdit = await trpcCall(baseUrl, "playlist.update", {
      cookie: bob.cookie,
      input: { playlistPublicId: playlistId, title: "Hijacked" },
    });
    expect(bobEdit.status).toBe(403);

    const bobAdd = await trpcCall(baseUrl, "playlist.addItem", {
      cookie: bob.cookie,
      input: { playlistPublicId: playlistId, videoPublicId: v1 },
    });
    expect(bobAdd.status).toBe(403);

    // Owner adds v1, v2, v3, plus duplicate v2
    const add1 = await trpcCall(baseUrl, "playlist.addItem", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, videoPublicId: v1 },
    });
    expect(add1.body.result.data.json).toMatchObject({ added: true, alreadyPresent: false });

    await trpcCall(baseUrl, "playlist.addItem", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, videoPublicId: v2 },
    });
    await trpcCall(baseUrl, "playlist.addItem", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, videoPublicId: v3 },
    });

    const dupAdd = await trpcCall(baseUrl, "playlist.addItem", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, videoPublicId: v2 },
    });
    expect(dupAdd.status).toBe(200);
    expect(dupAdd.body.result.data.json).toMatchObject({ added: false, alreadyPresent: true });

    // Reorder items: [v3, v1, v2] and verify persistence
    const badReorder = await trpcCall(baseUrl, "playlist.reorderItems", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, orderedVideoPublicIds: [v1, v1, v2] },
    });
    expect(badReorder.status).toBe(400);

    const reorder = await trpcCall(baseUrl, "playlist.reorderItems", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, orderedVideoPublicIds: [v3, v1, v2] },
    });
    expect(reorder.status).toBe(200);

    // Make playlist public + also add Alice's own private video (must stay hidden from Bob!)
    await trpcCall(baseUrl, "playlist.addItem", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, videoPublicId: alicePrivate },
    });
    const edited = await trpcCall(baseUrl, "playlist.update", {
      cookie: alice.cookie,
      input: {
        playlistPublicId: playlistId,
        title: "Architecture Series v2",
        description: "Updated summary",
        visibility: "public",
      },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.result.data.json).toMatchObject({
      title: "Architecture Series v2",
      description: "Updated summary",
      visibility: "public",
    });

    // Bob views public playlist: sees [v3, v1, v2] in persisted order, NOT alicePrivate
    const bobPublic = await trpcCall(baseUrl, "playlist.getById", {
      method: "GET",
      cookie: bob.cookie,
      input: { playlistPublicId: playlistId },
    });
    expect(bobPublic.status).toBe(200);
    expect(
      bobPublic.body.result.data.json.items.map((item: any) => item.video.publicId)
    ).toEqual([v3, v1, v2]);
    expect(bobPublic.body.result.data.json.videoCount).toBe(3);

    // Remove item & compact positions
    const removeV1 = await trpcCall(baseUrl, "playlist.removeItem", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId, videoPublicId: v1 },
    });
    expect(removeV1.body.result.data.json.removed).toBe(true);

    const afterRemove = await trpcCall(baseUrl, "playlist.getById", {
      method: "GET",
      input: { playlistPublicId: playlistId },
    });
    expect(
      afterRemove.body.result.data.json.items.map((item: any) => item.video.publicId)
    ).toEqual([v3, v2]);

    // Bob cannot delete Alice's playlist
    const bobDelete = await trpcCall(baseUrl, "playlist.delete", {
      cookie: bob.cookie,
      input: { playlistPublicId: playlistId },
    });
    expect(bobDelete.status).toBe(403);

    // Alice deletes playlist
    const aliceDelete = await trpcCall(baseUrl, "playlist.delete", {
      cookie: alice.cookie,
      input: { playlistPublicId: playlistId },
    });
    expect(aliceDelete.status).toBe(200);

    const missing = await trpcCall(baseUrl, "playlist.getById", {
      method: "GET",
      input: { playlistPublicId: playlistId },
    });
    expect(missing.status).toBe(404);
  });

  it("handles Watch Later save, remove, duplicate prevention, isolation, system playlist protection, and pagination", async () => {
    const creator = await registerUser(baseUrl, {
      name: "WL Creator",
      email: "wl-creator@example.com",
      handle: "wl-creator",
    });
    const viewerA = await registerUser(baseUrl, {
      name: "Viewer A",
      email: "wl-a@example.com",
      handle: "wl-a",
    });
    const viewerB = await registerUser(baseUrl, {
      name: "Viewer B",
      email: "wl-b@example.com",
      handle: "wl-b",
    });

    const db = await getDb();
    const baseMs = Date.now() - 120_000;
    const videoIds = Array.from({ length: 28 }, (_, i) => `wl-vid-${String(i + 1).padStart(2, "0")}`);
    await db.insert(videos).values(
      videoIds.map((publicId, i) => ({
        publicId,
        userId: creator.userId,
        title: `Watch Later Video ${i + 1}`,
        videoUrl: `/api/media/videos/${publicId}`,
        visibility: "public" as const,
        status: "ready" as const,
        durationSeconds: 90,
        createdAt: new Date(baseMs + i * 1000),
        updatedAt: new Date(baseMs + i * 1000),
      }))
    );

    // Private video by creator cannot be saved by Viewer A
    const privId = "wl-vid-private";
    await db.insert(videos).values({
      publicId: privId,
      userId: creator.userId,
      title: "Secret Video",
      videoUrl: `/api/media/videos/${privId}`,
      visibility: "private",
      status: "ready",
      durationSeconds: 60,
    });
    const privSave = await trpcCall(baseUrl, "watchLater.save", {
      cookie: viewerA.cookie,
      input: { videoPublicId: privId },
    });
    expect(privSave.status).toBe(403);

    // Save first video twice -> no duplicate
    const s1 = await trpcCall(baseUrl, "watchLater.save", {
      cookie: viewerA.cookie,
      input: { videoPublicId: videoIds[0] },
    });
    expect(s1.body.result.data.json).toMatchObject({ saved: true, alreadyPresent: false });

    const s1Dup = await trpcCall(baseUrl, "watchLater.save", {
      cookie: viewerA.cookie,
      input: { videoPublicId: videoIds[0] },
    });
    expect(s1Dup.body.result.data.json).toMatchObject({ saved: true, alreadyPresent: true });

    // Save remaining 27 videos for pagination test
    for (let i = 1; i < videoIds.length; i += 1) {
      const res = await trpcCall(baseUrl, "watchLater.save", {
        cookie: viewerA.cookie,
        input: { videoPublicId: videoIds[i] },
      });
      expect(res.status).toBe(200);
    }

    // Watch Later system playlist MUST NOT appear in custom playlists or be accessible via playlist.getById
    const myPlaylists = await trpcCall(baseUrl, "playlist.listMine", {
      method: "GET",
      cookie: viewerA.cookie,
    });
    expect(myPlaylists.body.result.data.json).toHaveLength(0);

    const [wlRow] = await db
      .select()
      .from(playlists)
      .where(and(eq(playlists.userId, viewerA.userId), eq(playlists.isSystemWatchLater, true)))
      .limit(1);
    expect(wlRow).toBeTruthy();

    const directPlRead = await trpcCall(baseUrl, "playlist.getById", {
      method: "GET",
      cookie: viewerA.cookie,
      input: { playlistPublicId: wlRow!.publicId },
    });
    expect(directPlRead.status).toBe(404);

    // User isolation: Viewer B sees 0 Watch Later entries and cannot remove Viewer A's entry
    const bList = await trpcCall(baseUrl, "watchLater.list", {
      method: "GET",
      cookie: viewerB.cookie,
    });
    expect(bList.body.result.data.json.totalCount).toBe(0);

    const bRemove = await trpcCall(baseUrl, "watchLater.remove", {
      cookie: viewerB.cookie,
      input: { videoPublicId: videoIds[0] },
    });
    expect(bRemove.body.result.data.json.removed).toBe(false);

    // Paginate Viewer A's Watch Later with fixed limit=12
    let collected: Array<{ video: { publicId: string } }> = [];
    let offset: number | null = 0;
    const pageSizes: number[] = [];
    while (offset !== null) {
      const res = await trpcCall(baseUrl, "watchLater.list", {
        method: "GET",
        cookie: viewerA.cookie,
        input: { limit: 12, offset },
      });
      expect(res.status).toBe(200);
      const page = res.body.result.data.json;
      expect(page.totalCount).toBe(28);
      pageSizes.push(page.items.length);
      collected = mergeUniqueByKey(collected, page.items, (item) => item.video.publicId);
      offset = page.hasMore ? page.nextOffset : null;
    }
    expect(pageSizes).toEqual([12, 12, 4]);
    expect(collected).toHaveLength(28);

    // Remove one entry
    const removed = await trpcCall(baseUrl, "watchLater.remove", {
      cookie: viewerA.cookie,
      input: { videoPublicId: videoIds[5] },
    });
    expect(removed.body.result.data.json).toMatchObject({ saved: false, removed: true });

    const idsAfter = await trpcCall(baseUrl, "watchLater.listVideoIds", {
      method: "GET",
      cookie: viewerA.cookie,
    });
    expect(idsAfter.body.result.data.json).toHaveLength(27);
    expect(idsAfter.body.result.data.json).not.toContain(videoIds[5]);
  });

  it("records watch history safely, deduplicates repeated views, isolates users, excludes inaccessible videos, and paginates", async () => {
    const creator = await registerUser(baseUrl, {
      name: "History Creator",
      email: "hist-creator@example.com",
      handle: "hist-creator",
    });
    const viewerA = await registerUser(baseUrl, {
      name: "History A",
      email: "hist-a@example.com",
      handle: "hist-a",
    });
    const viewerB = await registerUser(baseUrl, {
      name: "History B",
      email: "hist-b@example.com",
      handle: "hist-b",
    });

    const db = await getDb();
    const baseMs = Date.now() - 200_000;
    const publicIds = Array.from({ length: 34 }, (_, i) => `hist-vid-${String(i + 1).padStart(2, "0")}`);
    await db.insert(videos).values(
      publicIds.map((publicId, i) => ({
        publicId,
        userId: creator.userId,
        title: `History Video ${i + 1}`,
        videoUrl: `/api/media/videos/${publicId}`,
        visibility: "public" as const,
        status: "ready" as const,
        durationSeconds: 300,
        createdAt: new Date(baseMs + i * 1000),
        updatedAt: new Date(baseMs + i * 1000),
      }))
    );

    // Inaccessible videos (private, blocked, processing, missing) must NOT be recorded
    await db.insert(videos).values([
      {
        publicId: "hist-private",
        userId: creator.userId,
        title: "Private",
        videoUrl: "/api/media/videos/hist-private",
        visibility: "private",
        status: "ready",
        durationSeconds: 60,
      },
      {
        publicId: "hist-blocked",
        userId: creator.userId,
        title: "Blocked",
        videoUrl: "/api/media/videos/hist-blocked",
        visibility: "public",
        status: "blocked",
        durationSeconds: 60,
      },
      {
        publicId: "hist-processing",
        userId: creator.userId,
        title: "Processing",
        videoUrl: "/api/media/videos/hist-processing",
        visibility: "public",
        status: "processing",
        durationSeconds: 60,
      },
    ]);

    for (const badId of ["hist-private", "hist-blocked", "hist-processing", "does-not-exist"]) {
      const badRes = await trpcCall(baseUrl, "history.recordView", {
        cookie: viewerA.cookie,
        input: { videoPublicId: badId, progressSeconds: 10 },
      });
      expect([403, 404]).toContain(badRes.status);
    }

    const anonList = await trpcCall(baseUrl, "history.list", { method: "GET" });
    expect(anonList.status).toBe(401);

    // Record 34 views in order so last item is newest initially
    for (let i = 0; i < publicIds.length; i += 1) {
      const rec = await trpcCall(baseUrl, "history.recordView", {
        cookie: viewerA.cookie,
        input: { videoPublicId: publicIds[i], progressSeconds: 20 },
      });
      expect(rec.status).toBe(200);
    }

    // Re-watch video[0] with updated progress -> updates existing entry rather than adding row #35
    await new Promise((r) => setTimeout(r, 15));
    const rewatch = await trpcCall(baseUrl, "history.recordView", {
      cookie: viewerA.cookie,
      input: { videoPublicId: publicIds[0], progressSeconds: 145 },
    });
    expect(rewatch.status).toBe(200);

    const dbHistoryRows = await db
      .select()
      .from(watchHistory)
      .where(eq(watchHistory.userId, viewerA.userId));
    expect(dbHistoryRows).toHaveLength(34);

    // Reverse chronological order puts re-watched video[0] first with updated progressSeconds
    const firstPage = await trpcCall(baseUrl, "history.list", {
      method: "GET",
      cookie: viewerA.cookie,
      input: { limit: 15, offset: 0 },
    });
    expect(firstPage.status).toBe(200);
    expect(firstPage.body.result.data.json.totalCount).toBe(34);
    expect(firstPage.body.result.data.json.items[0].video.publicId).toBe(publicIds[0]);
    expect(firstPage.body.result.data.json.items[0].progressSeconds).toBe(145);

    // If a watched video later becomes blocked, history.list must exclude it
    await db
      .update(videos)
      .set({ status: "blocked" })
      .where(eq(videos.publicId, publicIds[1]));

    // Paginate all remaining 33 accessible entries cleanly
    let collected: Array<{ video: { publicId: string } }> = [];
    let offset: number | null = 0;
    const pageSizes: number[] = [];
    while (offset !== null) {
      const res = await trpcCall(baseUrl, "history.list", {
        method: "GET",
        cookie: viewerA.cookie,
        input: { limit: 15, offset },
      });
      expect(res.status).toBe(200);
      const page = res.body.result.data.json;
      expect(page.totalCount).toBe(33);
      pageSizes.push(page.items.length);
      collected = mergeUniqueByKey(collected, page.items, (item) => item.video.publicId);
      offset = page.hasMore ? page.nextOffset : null;
    }
    expect(pageSizes).toEqual([15, 15, 3]);
    expect(collected).toHaveLength(33);
    expect(collected.map((c) => c.video.publicId)).not.toContain(publicIds[1]);

    // User B records 1 video -> isolated from User A
    await trpcCall(baseUrl, "history.recordView", {
      cookie: viewerB.cookie,
      input: { videoPublicId: publicIds[2], progressSeconds: 5 },
    });

    // Viewer B cannot remove Viewer A's entry, and Viewer B clearing history preserves Viewer A's history
    const removeOne = await trpcCall(baseUrl, "history.removeEntry", {
      cookie: viewerA.cookie,
      input: { videoPublicId: publicIds[0] },
    });
    expect(removeOne.body.result.data.json.removed).toBe(true);

    const bClear = await trpcCall(baseUrl, "history.clearAll", {
      cookie: viewerB.cookie,
    });
    expect(bClear.body.result.data.json.deletedCount).toBe(1);

    const aStillHas = await trpcCall(baseUrl, "history.list", {
      method: "GET",
      cookie: viewerA.cookie,
    });
    expect(aStillHas.body.result.data.json.totalCount).toBe(32);

    // Search filter + wildcard escaping
    const searchPct = await trpcCall(baseUrl, "history.list", {
      method: "GET",
      cookie: viewerA.cookie,
      input: { search: "%", limit: 15, offset: 0 },
    });
    expect(searchPct.body.result.data.json.totalCount).toBe(0);

    // Viewer A clears entire history
    const aClear = await trpcCall(baseUrl, "history.clearAll", {
      cookie: viewerA.cookie,
    });
    expect(aClear.body.result.data.json.deletedCount).toBe(33);

    const afterClear = await trpcCall(baseUrl, "history.list", {
      method: "GET",
      cookie: viewerA.cookie,
    });
    expect(afterClear.body.result.data.json.totalCount).toBe(0);
    expect(afterClear.body.result.data.json.items).toHaveLength(0);
  });

  it("handles concurrent Watch Later saves for a new user with a single Watch Later playlist and isolated state", async () => {
    const creator = await registerUser(baseUrl, {
      name: "Concurrent WL Creator",
      email: "cwl-creator@example.com",
      handle: "cwl-creator",
    });
    const newUser = await registerUser(baseUrl, {
      name: "Concurrent WL User",
      email: "cwl-user@example.com",
      handle: "cwl-user",
    });
    const otherUser = await registerUser(baseUrl, {
      name: "Isolated WL User",
      email: "cwl-other@example.com",
      handle: "cwl-other",
    });

    const videoPublicId = await uploadAndCreateVideo(baseUrl, creator.cookie, {
      title: "Concurrent Save Target",
    });

    const [res1, res2] = await Promise.all([
      trpcCall(baseUrl, "watchLater.save", {
        cookie: newUser.cookie,
        input: { videoPublicId },
      }),
      trpcCall(baseUrl, "watchLater.save", {
        cookie: newUser.cookie,
        input: { videoPublicId },
      }),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res1.body.result.data.json.saved).toBe(true);
    expect(res2.body.result.data.json.saved).toBe(true);

    const flags = [
      res1.body.result.data.json.alreadyPresent,
      res2.body.result.data.json.alreadyPresent,
    ].sort();
    expect(flags).toEqual([false, true]);

    const db = await getDb();
    const wlPlaylists = await db
      .select()
      .from(playlists)
      .where(and(eq(playlists.userId, newUser.userId), eq(playlists.isSystemWatchLater, true)));
    expect(wlPlaylists).toHaveLength(1);

    const itemsInWl = await db
      .select()
      .from(playlistItems)
      .where(eq(playlistItems.playlistId, wlPlaylists[0]!.id));
    expect(itemsInWl).toHaveLength(1);

    const listRes = await trpcCall(baseUrl, "watchLater.list", {
      method: "GET",
      cookie: newUser.cookie,
    });
    expect(listRes.status).toBe(200);
    expect(listRes.body.result.data.json.totalCount).toBe(1);
    expect(listRes.body.result.data.json.items).toHaveLength(1);

    const otherListRes = await trpcCall(baseUrl, "watchLater.list", {
      method: "GET",
      cookie: otherUser.cookie,
    });
    expect(otherListRes.status).toBe(200);
    expect(otherListRes.body.result.data.json.totalCount).toBe(0);
    expect(otherListRes.body.result.data.json.items).toHaveLength(0);
  });
});
