import { COOKIE_NAME } from "@shared/const";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comments, users, videos } from "../drizzle/schema";
import { mergeUniqueByKey } from "../client/src/lib/pagination";
import { createApp } from "./_core/index";
import { clearRateLimits } from "./_core/rateLimit";
import { closeDb, getDb } from "./db";

function makeSampleMp4(payload = "SOCIAL-MP4-DATA"): Buffer {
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

async function registerAndCreateVideo(
  baseUrl: string,
  opts: {
    name: string;
    email: string;
    handle: string;
    title?: string;
    visibility?: "public" | "unlisted" | "private";
  }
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

  let publicId: string | null = null;
  if (opts.title) {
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
        durationSeconds: 30,
        videoStorageKey: up.storageKey,
      },
    });
    publicId = vid.body.result.data.json.publicId as string;
  }

  return { cookie, userId, publicId };
}

describe("Phase 4 Stage A: Likes, Comments, Subscriptions, & Feed", () => {
  let tmpDir: string;
  let server: ReturnType<Awaited<ReturnType<typeof createApp>>["listen"]> | null = null;
  let baseUrl = "";

  beforeEach(async () => {
    clearRateLimits();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phase4a-"));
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

  it("handles video like, unlike, duplicate-like prevention, accurate counts, and access control", async () => {
    const alice = await registerAndCreateVideo(baseUrl, {
      name: "Alice",
      email: "alice@example.com",
      handle: "alice-ch",
      title: "Alice Public Video",
      visibility: "public",
    });
    const bob = await registerAndCreateVideo(baseUrl, {
      name: "Bob",
      email: "bob@example.com",
      handle: "bob-ch",
      title: "Bob Private Video",
      visibility: "private",
    });
    const publicId = alice.publicId!;

    // Unauthenticated like rejected
    const unauthLike = await trpcCall(baseUrl, "engagement.likeVideo", {
      input: { publicId },
    });
    expect(unauthLike.status).toBe(401);

    // Unauthenticated state read works
    const initialState = await trpcCall(baseUrl, "engagement.getLikeState", {
      method: "GET",
      input: { publicId },
    });
    expect(initialState.body.result.data.json).toEqual({ likesCount: 0, isLiked: false });

    // Bob likes twice -> duplicate prevented, count stays 1
    const like1 = await trpcCall(baseUrl, "engagement.likeVideo", {
      cookie: bob.cookie,
      input: { publicId },
    });
    expect(like1.body.result.data.json).toEqual({ likesCount: 1, isLiked: true });

    const likeDup = await trpcCall(baseUrl, "engagement.likeVideo", {
      cookie: bob.cookie,
      input: { publicId },
    });
    expect(likeDup.body.result.data.json).toEqual({ likesCount: 1, isLiked: true });

    // Alice also likes -> count becomes 2, reflected on feed
    const likeAlice = await trpcCall(baseUrl, "engagement.likeVideo", {
      cookie: alice.cookie,
      input: { publicId },
    });
    expect(likeAlice.body.result.data.json).toEqual({ likesCount: 2, isLiked: true });

    const feed = await trpcCall(baseUrl, "video.listFeed", { method: "GET" });
    expect(feed.body.result.data.json[0].likesCount).toBe(2);

    // Bob unlikes -> count drops to 1
    const unlikeBob = await trpcCall(baseUrl, "engagement.unlikeVideo", {
      cookie: bob.cookie,
      input: { publicId },
    });
    expect(unlikeBob.body.result.data.json).toEqual({ likesCount: 1, isLiked: false });

    // Alice cannot like Bob's private video
    const privateLike = await trpcCall(baseUrl, "engagement.likeVideo", {
      cookie: alice.cookie,
      input: { publicId: bob.publicId! },
    });
    expect(privateLike.status).toBe(403);

    // Blocked video cannot be liked by non-owner
    const db = await getDb();
    await db.update(videos).set({ status: "blocked" }).where(eq(videos.publicId, publicId));
    const blockedLike = await trpcCall(baseUrl, "engagement.likeVideo", {
      cookie: bob.cookie,
      input: { publicId },
    });
    expect(blockedLike.status).toBe(403);
  });

  it("supports comment CRUD, replies, pagination, validation, and owner/admin moderation", async () => {
    const creator = await registerAndCreateVideo(baseUrl, {
      name: "Creator",
      email: "creator@example.com",
      handle: "creator-ch",
      title: "Tutorial Video",
    });
    const commenter = await registerAndCreateVideo(baseUrl, {
      name: "Commenter",
      email: "commenter@example.com",
      handle: "commenter-ch",
    });
    const adminUser = await registerAndCreateVideo(baseUrl, {
      name: "Admin Mod",
      email: "admin@example.com",
      handle: "admin-ch",
    });

    const db = await getDb();
    await db.update(users).set({ role: "admin" }).where(eq(users.id, adminUser.userId));

    const publicId = creator.publicId!;

    // Reject empty and excessively long comments
    const emptyRes = await trpcCall(baseUrl, "comment.create", {
      cookie: commenter.cookie,
      input: { publicId, body: "   " },
    });
    expect(emptyRes.status).toBe(400);

    const longRes = await trpcCall(baseUrl, "comment.create", {
      cookie: commenter.cookie,
      input: { publicId, body: "a".repeat(2001) },
    });
    expect(longRes.status).toBe(400);

    // Create 3 top-level comments and 1 reply
    const c1 = await trpcCall(baseUrl, "comment.create", {
      cookie: commenter.cookie,
      input: { publicId, body: "First comment" },
    });
    expect(c1.status).toBe(200);
    const c1Id = c1.body.result.data.json.comment.id as number;

    const reply1 = await trpcCall(baseUrl, "comment.create", {
      cookie: creator.cookie,
      input: { publicId, parentId: c1Id, body: "Thanks for watching!" },
    });
    expect(reply1.status).toBe(200);
    expect(reply1.body.result.data.json.totalCount).toBe(2);

    await trpcCall(baseUrl, "comment.create", {
      cookie: commenter.cookie,
      input: { publicId, body: "Second comment" },
    });
    const c3 = await trpcCall(baseUrl, "comment.create", {
      cookie: commenter.cookie,
      input: { publicId, body: "Third comment" },
    });
    const c3Id = c3.body.result.data.json.comment.id as number;

    // Pagination & no sensitive user fields exposed
    const page1 = await trpcCall(baseUrl, "comment.list", {
      method: "GET",
      input: { publicId, limit: 2, offset: 0 },
    });
    expect(page1.status).toBe(200);
    expect(page1.body.result.data.json.totalCount).toBe(4);
    expect(page1.body.result.data.json.items).toHaveLength(2);
    expect(page1.body.result.data.json.hasMore).toBe(true);
    expect(JSON.stringify(page1.body)).not.toContain("commenter@example.com");

    const page2 = await trpcCall(baseUrl, "comment.list", {
      method: "GET",
      input: { publicId, limit: 2, offset: 2 },
    });
    expect(page2.body.result.data.json.items).toHaveLength(1);
    expect(page2.body.result.data.json.items[0].replies).toHaveLength(1);
    expect(page2.body.result.data.json.hasMore).toBe(false);

    // Owner can edit own comment; non-owner (even admin) cannot edit another's comment
    const editOk = await trpcCall(baseUrl, "comment.update", {
      cookie: commenter.cookie,
      input: { commentId: c3Id, body: "Third comment edited" },
    });
    expect(editOk.status).toBe(200);
    expect(editOk.body.result.data.json.body).toBe("Third comment edited");

    const nonOwnerEdit = await trpcCall(baseUrl, "comment.update", {
      cookie: creator.cookie,
      input: { commentId: c3Id, body: "Hijack" },
    });
    expect(nonOwnerEdit.status).toBe(403);

    const adminEdit = await trpcCall(baseUrl, "comment.update", {
      cookie: adminUser.cookie,
      input: { commentId: c3Id, body: "Admin edit" },
    });
    expect(adminEdit.status).toBe(403);

    // Non-owner non-admin cannot delete comment
    const nonOwnerDel = await trpcCall(baseUrl, "comment.delete", {
      cookie: creator.cookie,
      input: { commentId: c3Id },
    });
    expect(nonOwnerDel.status).toBe(403);

    // Admin CAN delete/moderate another user's comment
    const adminDel = await trpcCall(baseUrl, "comment.delete", {
      cookie: adminUser.cookie,
      input: { commentId: c3Id },
    });
    expect(adminDel.status).toBe(200);
    expect(adminDel.body.result.data.json.totalCount).toBe(3);

    // Deleting c1 also cascades its reply
    const ownerDel = await trpcCall(baseUrl, "comment.delete", {
      cookie: commenter.cookie,
      input: { commentId: c1Id },
    });
    expect(ownerDel.status).toBe(200);
    expect(ownerDel.body.result.data.json.deletedCount).toBe(2);
    expect(ownerDel.body.result.data.json.totalCount).toBe(1);
  });

  it("enforces subscription rules, privacy-protected subscriber list, and paginated subscribed feed", async () => {
    const creatorA = await registerAndCreateVideo(baseUrl, {
      name: "Creator A",
      email: "a@example.com",
      handle: "creator-a",
      title: "A Public 1",
      visibility: "public",
    });

    // Add second public video and one private video for Creator A
    const upA2 = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${creatorA.cookie}` },
        body: makeSampleMp4("A2"),
      })
    ).json()) as { storageKey: string };
    await trpcCall(baseUrl, "video.create", {
      cookie: creatorA.cookie,
      input: {
        title: "A Public 2",
        visibility: "public",
        durationSeconds: 15,
        videoStorageKey: upA2.storageKey,
      },
    });

    const upAPriv = (await (
      await fetch(`${baseUrl}/api/media/upload/video`, {
        method: "POST",
        headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${creatorA.cookie}` },
        body: makeSampleMp4("APRIV"),
      })
    ).json()) as { storageKey: string };
    await trpcCall(baseUrl, "video.create", {
      cookie: creatorA.cookie,
      input: {
        title: "A Private",
        visibility: "private",
        durationSeconds: 15,
        videoStorageKey: upAPriv.storageKey,
      },
    });

    const creatorB = await registerAndCreateVideo(baseUrl, {
      name: "Creator B",
      email: "b@example.com",
      handle: "creator-b",
      title: "B Unsubscribed Public",
      visibility: "public",
    });
    const viewer = await registerAndCreateVideo(baseUrl, {
      name: "Viewer User",
      email: "viewer-sub@example.com",
      handle: "viewer-sub",
    });

    // Prevent subscribing to own channel
    const selfSub = await trpcCall(baseUrl, "subscription.subscribe", {
      cookie: creatorA.cookie,
      input: { channelHandle: "creator-a" },
    });
    expect(selfSub.status).toBe(400);

    // Viewer subscribes to Creator A twice -> count stays 1
    const sub1 = await trpcCall(baseUrl, "subscription.subscribe", {
      cookie: viewer.cookie,
      input: { channelHandle: "creator-a" },
    });
    expect(sub1.status).toBe(200);
    expect(sub1.body.result.data.json).toMatchObject({ subscriberCount: 1, isSubscribed: true });

    const subDup = await trpcCall(baseUrl, "subscription.subscribe", {
      cookie: viewer.cookie,
      input: { channelHandle: "creator-a" },
    });
    expect(subDup.body.result.data.json.subscriberCount).toBe(1);

    // Privacy check: Creator B cannot view Creator A's subscriber list
    const forbiddenSubs = await trpcCall(baseUrl, "subscription.listSubscribers", {
      method: "GET",
      cookie: creatorB.cookie,
      input: { channelHandle: "creator-a" },
    });
    expect(forbiddenSubs.status).toBe(403);

    // Creator A CAN view subscriber list, and viewer's email is NOT leaked
    const ownerSubs = await trpcCall(baseUrl, "subscription.listSubscribers", {
      method: "GET",
      cookie: creatorA.cookie,
      input: { channelHandle: "creator-a" },
    });
    expect(ownerSubs.status).toBe(200);
    expect(ownerSubs.body.result.data.json.items).toHaveLength(1);
    expect(ownerSubs.body.result.data.json.items[0].handle).toBe("viewer-sub");
    expect(JSON.stringify(ownerSubs.body)).not.toContain("viewer-sub@example.com");

    // Subscribed feed returns ONLY Creator A's 2 public videos, with pagination
    const feedPage1 = await trpcCall(baseUrl, "subscription.feed", {
      method: "GET",
      cookie: viewer.cookie,
      input: { limit: 1, offset: 0 },
    });
    expect(feedPage1.status).toBe(200);
    expect(feedPage1.body.result.data.json.totalCount).toBe(2);
    expect(feedPage1.body.result.data.json.items).toHaveLength(1);
    expect(feedPage1.body.result.data.json.hasMore).toBe(true);

    const feedPage2 = await trpcCall(baseUrl, "subscription.feed", {
      method: "GET",
      cookie: viewer.cookie,
      input: { limit: 1, offset: 1 },
    });
    expect(feedPage2.body.result.data.json.items).toHaveLength(1);
    expect(feedPage2.body.result.data.json.hasMore).toBe(false);

    const titles = [
      feedPage1.body.result.data.json.items[0].title,
      feedPage2.body.result.data.json.items[0].title,
    ].sort();
    expect(titles).toEqual(["A Public 1", "A Public 2"]);

    // Unsubscribe removes from feed and decrements count
    const unsub = await trpcCall(baseUrl, "subscription.unsubscribe", {
      cookie: viewer.cookie,
      input: { channelHandle: "creator-a" },
    });
    expect(unsub.body.result.data.json).toMatchObject({ subscriberCount: 0, isSubscribed: false });

    const emptyFeed = await trpcCall(baseUrl, "subscription.feed", {
      method: "GET",
      cookie: viewer.cookie,
    });
    expect(emptyFeed.body.result.data.json.totalCount).toBe(0);
    expect(emptyFeed.body.result.data.json.items).toHaveLength(0);
  });

  it("paginates >50 comments using fixed limit=15 and nextOffset without duplicates", async () => {
    const author = await registerAndCreateVideo(baseUrl, {
      name: "Bulk Comment Author",
      email: "bulk-comments@example.com",
      handle: "bulk-comment-author",
      title: "Many Comments Video",
    });

    const db = await getDb();
    const [videoRow] = await db
      .select({ id: videos.id })
      .from(videos)
      .where(eq(videos.publicId, author.publicId!))
      .limit(1);
    expect(videoRow).toBeTruthy();

    const baseMs = Date.now() - 120_000;
    await db.insert(comments).values(
      Array.from({ length: 55 }, (_, i) => ({
        videoId: videoRow!.id,
        userId: author.userId,
        body: `Seeded comment #${i + 1}`,
        createdAt: new Date(baseMs + i * 1000),
        updatedAt: new Date(baseMs + i * 1000),
      }))
    );

    const offsets: Array<number | null> = [];
    const pageSizes: number[] = [];
    const hasMoreFlags: boolean[] = [];
    let collected: Array<{ id: number; body: string }> = [];

    let offset: number | null = 0;
    while (offset !== null) {
      offsets.push(offset);
      const res = await trpcCall(baseUrl, "comment.list", {
        method: "GET",
        input: { publicId: author.publicId, limit: 15, offset },
      });
      expect(res.status).toBe(200);
      const page = res.body.result.data.json as {
        items: Array<{ id: number; body: string }>;
        totalCount: number;
        topLevelCount: number;
        hasMore: boolean;
        nextOffset: number | null;
      };
      expect(page.totalCount).toBe(55);
      expect(page.topLevelCount).toBe(55);
      pageSizes.push(page.items.length);
      hasMoreFlags.push(page.hasMore);
      collected = mergeUniqueByKey(collected, page.items, (c) => c.id);
      offset = page.hasMore ? page.nextOffset : null;
    }

    expect(offsets).toEqual([0, 15, 30, 45]);
    expect(pageSizes).toEqual([15, 15, 15, 10]);
    expect(hasMoreFlags).toEqual([true, true, true, false]);
    expect(collected).toHaveLength(55);
    expect(new Set(collected.map((c) => c.id)).size).toBe(55);

    // Overlapping page simulation: insert a newer comment before requesting offset 15 again
    const firstPage = (
      await trpcCall(baseUrl, "comment.list", {
        method: "GET",
        input: { publicId: author.publicId, limit: 15, offset: 0 },
      })
    ).body.result.data.json.items as Array<{ id: number; body: string }>;

    await trpcCall(baseUrl, "comment.create", {
      cookie: author.cookie,
      input: { publicId: author.publicId, body: "Brand new top comment" },
    });

    const shiftedSecondPage = (
      await trpcCall(baseUrl, "comment.list", {
        method: "GET",
        input: { publicId: author.publicId, limit: 15, offset: 15 },
      })
    ).body.result.data.json.items as Array<{ id: number; body: string }>;

    const mergedWithOverlap = mergeUniqueByKey(firstPage, shiftedSecondPage, (c) => c.id);
    // 1 item overlapped between old page 1 (0..14) and shifted page 2 (14..28)
    expect(mergedWithOverlap).toHaveLength(29);
    expect(new Set(mergedWithOverlap.map((c) => c.id)).size).toBe(29);
  });

  it("paginates >50 subscription feed videos using fixed limit=12 and nextOffset without duplicates", async () => {
    const creator = await registerAndCreateVideo(baseUrl, {
      name: "Bulk Creator",
      email: "bulk-creator@example.com",
      handle: "bulk-creator",
    });
    const subscriber = await registerAndCreateVideo(baseUrl, {
      name: "Bulk Subscriber",
      email: "bulk-subscriber@example.com",
      handle: "bulk-subscriber",
    });

    const subRes = await trpcCall(baseUrl, "subscription.subscribe", {
      cookie: subscriber.cookie,
      input: { channelHandle: "bulk-creator" },
    });
    expect(subRes.status).toBe(200);

    const db = await getDb();
    const baseMs = Date.now() - 120_000;
    await db.insert(videos).values(
      Array.from({ length: 55 }, (_, i) => {
        const publicId = `bulk-feed-vid-${String(i + 1).padStart(3, "0")}`;
        return {
          publicId,
          userId: creator.userId,
          title: `Feed Video #${i + 1}`,
          videoUrl: `/api/media/videos/${publicId}`,
          visibility: "public" as const,
          status: "ready" as const,
          durationSeconds: 45,
          createdAt: new Date(baseMs + i * 1000),
          updatedAt: new Date(baseMs + i * 1000),
        };
      })
    );

    const offsets: Array<number | null> = [];
    const pageSizes: number[] = [];
    const hasMoreFlags: boolean[] = [];
    let collected: Array<{ publicId: string; title: string }> = [];

    let offset: number | null = 0;
    while (offset !== null) {
      offsets.push(offset);
      const res = await trpcCall(baseUrl, "subscription.feed", {
        method: "GET",
        cookie: subscriber.cookie,
        input: { limit: 12, offset },
      });
      expect(res.status).toBe(200);
      const page = res.body.result.data.json as {
        items: Array<{ publicId: string; title: string }>;
        totalCount: number;
        hasMore: boolean;
        nextOffset: number | null;
      };
      expect(page.totalCount).toBe(55);
      pageSizes.push(page.items.length);
      hasMoreFlags.push(page.hasMore);
      collected = mergeUniqueByKey(collected, page.items, (v) => v.publicId);
      offset = page.hasMore ? page.nextOffset : null;
    }

    expect(offsets).toEqual([0, 12, 24, 36, 48]);
    expect(pageSizes).toEqual([12, 12, 12, 12, 7]);
    expect(hasMoreFlags).toEqual([true, true, true, true, false]);
    expect(collected).toHaveLength(55);
    expect(new Set(collected.map((v) => v.publicId)).size).toBe(55);

    // Overlapping page simulation when a newer video arrives between page fetches
    const feedPage1 = (
      await trpcCall(baseUrl, "subscription.feed", {
        method: "GET",
        cookie: subscriber.cookie,
        input: { limit: 12, offset: 0 },
      })
    ).body.result.data.json.items as Array<{ publicId: string; title: string }>;

    await db.insert(videos).values({
      publicId: "bulk-feed-vid-newest",
      userId: creator.userId,
      title: "Brand New Feed Video",
      videoUrl: "/api/media/videos/bulk-feed-vid-newest",
      visibility: "public",
      status: "ready",
      durationSeconds: 30,
      createdAt: new Date(baseMs + 200_000),
      updatedAt: new Date(baseMs + 200_000),
    });

    const shiftedFeedPage2 = (
      await trpcCall(baseUrl, "subscription.feed", {
        method: "GET",
        cookie: subscriber.cookie,
        input: { limit: 12, offset: 12 },
      })
    ).body.result.data.json.items as Array<{ publicId: string; title: string }>;

    const mergedFeed = mergeUniqueByKey(feedPage1, shiftedFeedPage2, (v) => v.publicId);
    expect(mergedFeed).toHaveLength(23);
    expect(new Set(mergedFeed.map((v) => v.publicId)).size).toBe(23);
  });
});
