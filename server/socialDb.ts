import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  categories,
  channels,
  comments,
  subscriptions,
  users,
  videoLikes,
  videos,
  type User,
  type Video,
} from "../drizzle/schema";
import { normalizeHandle } from "./_core/localAuth";
import { getDb, videoWithChannelSelection, type VideoWithChannel } from "./db";

export class SocialError extends Error {
  readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST";
  constructor(code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST", message: string) {
    super(message);
    this.code = code;
  }
}

export async function assertAccessibleVideo(
  publicId: string,
  viewer: User | null
): Promise<{ video: Video; isOwner: boolean }> {
  const db = await getDb();
  const rows = await db.select().from(videos).where(eq(videos.publicId, publicId)).limit(1);
  const video = rows[0];
  if (!video) {
    throw new SocialError("NOT_FOUND", "Video not found.");
  }

  if (video.status === "blocked") {
    throw new SocialError("FORBIDDEN", "This video is unavailable.");
  }

  const isOwner = Boolean(viewer && (viewer.id === video.userId || viewer.role === "admin"));
  if (video.visibility === "private" && !isOwner) {
    throw new SocialError("FORBIDDEN", "This video is private.");
  }
  if (video.status !== "ready" && !isOwner) {
    throw new SocialError("FORBIDDEN", "This video is unavailable.");
  }

  return { video, isOwner };
}

// ============================================================================
// Video Likes
// ============================================================================

export async function getVideoLikeState(
  publicId: string,
  viewer: User | null
): Promise<{ likesCount: number; isLiked: boolean }> {
  const { video } = await assertAccessibleVideo(publicId, viewer);
  const db = await getDb();

  const countRow = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(videoLikes)
    .where(and(eq(videoLikes.videoId, video.id), eq(videoLikes.value, 1)))
    .limit(1);

  let isLiked = false;
  if (viewer) {
    const userRow = await db
      .select({ value: videoLikes.value })
      .from(videoLikes)
      .where(and(eq(videoLikes.videoId, video.id), eq(videoLikes.userId, viewer.id)))
      .limit(1);
    isLiked = userRow[0]?.value === 1;
  }

  return {
    likesCount: countRow[0]?.count ?? 0,
    isLiked,
  };
}

export async function setVideoLikeState(
  publicId: string,
  user: User,
  liked: boolean
): Promise<{ likesCount: number; isLiked: boolean }> {
  const { video } = await assertAccessibleVideo(publicId, user);
  const db = await getDb();

  if (liked) {
    await db
      .insert(videoLikes)
      .values({
        userId: user.id,
        videoId: video.id,
        value: 1,
        createdAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [videoLikes.userId, videoLikes.videoId],
        set: { value: 1 },
      });
  } else {
    await db
      .delete(videoLikes)
      .where(and(eq(videoLikes.userId, user.id), eq(videoLikes.videoId, video.id)));
  }

  return getVideoLikeState(publicId, user);
}

// ============================================================================
// Comments & Replies
// ============================================================================

export interface PublicCommentAuthor {
  userId: number;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
}

export interface CommentNode {
  id: number;
  parentId: number | null;
  body: string;
  createdAt: Date;
  updatedAt: Date;
  isEdited: boolean;
  canEdit: boolean;
  canDelete: boolean;
  author: PublicCommentAuthor;
  replies: CommentNode[];
}

export interface PaginatedCommentsResult {
  items: CommentNode[];
  totalCount: number;
  topLevelCount: number;
  hasMore: boolean;
  nextOffset: number | null;
}

function mapCommentRow(
  row: {
    id: number;
    parentId: number | null;
    body: string;
    createdAt: Date;
    updatedAt: Date;
    userId: number;
    userName: string | null;
    channelName: string | null;
    channelHandle: string | null;
    channelAvatarUrl: string | null;
  },
  viewer: User | null
): CommentNode {
  const displayName = row.channelName || row.userName || "MyTube Viewer";
  return {
    id: row.id,
    parentId: row.parentId,
    body: row.body,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    isEdited: row.updatedAt.getTime() > row.createdAt.getTime() + 1000,
    canEdit: Boolean(viewer && viewer.id === row.userId),
    canDelete: Boolean(viewer && (viewer.id === row.userId || viewer.role === "admin")),
    author: {
      userId: row.userId,
      displayName,
      handle: row.channelHandle,
      avatarUrl: row.channelAvatarUrl,
    },
    replies: [],
  };
}

export async function listVideoComments(
  publicId: string,
  viewer: User | null,
  options: { limit?: number; offset?: number } = {}
): Promise<PaginatedCommentsResult> {
  const { video } = await assertAccessibleVideo(publicId, viewer);
  const db = await getDb();

  const limit = Math.min(50, Math.max(1, options.limit ?? 20));
  const offset = Math.max(0, options.offset ?? 0);

  const [totalRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(comments)
    .where(eq(comments.videoId, video.id));

  const [topLevelRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(comments)
    .where(and(eq(comments.videoId, video.id), isNull(comments.parentId)));

  const topRows = await db
    .select({
      id: comments.id,
      parentId: comments.parentId,
      body: comments.body,
      createdAt: comments.createdAt,
      updatedAt: comments.updatedAt,
      userId: comments.userId,
      userName: users.name,
      channelName: channels.displayName,
      channelHandle: channels.handle,
      channelAvatarUrl: channels.avatarUrl,
    })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .leftJoin(channels, eq(comments.userId, channels.userId))
    .where(and(eq(comments.videoId, video.id), isNull(comments.parentId)))
    .orderBy(desc(comments.createdAt), desc(comments.id))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = topRows.length > limit;
  const pageTopRows = hasMore ? topRows.slice(0, limit) : topRows;
  const topIds = pageTopRows.map((r) => r.id);

  const repliesByParent = new Map<number, CommentNode[]>();
  if (topIds.length > 0) {
    const replyRows = await db
      .select({
        id: comments.id,
        parentId: comments.parentId,
        body: comments.body,
        createdAt: comments.createdAt,
        updatedAt: comments.updatedAt,
        userId: comments.userId,
        userName: users.name,
        channelName: channels.displayName,
        channelHandle: channels.handle,
        channelAvatarUrl: channels.avatarUrl,
      })
      .from(comments)
      .innerJoin(users, eq(comments.userId, users.id))
      .leftJoin(channels, eq(comments.userId, channels.userId))
      .where(and(eq(comments.videoId, video.id), inArray(comments.parentId, topIds)))
      .orderBy(asc(comments.createdAt), asc(comments.id));

    for (const row of replyRows) {
      if (row.parentId === null) continue;
      const list = repliesByParent.get(row.parentId) ?? [];
      list.push(mapCommentRow(row, viewer));
      repliesByParent.set(row.parentId, list);
    }
  }

  const items: CommentNode[] = pageTopRows.map((row) => {
    const node = mapCommentRow(row, viewer);
    node.replies = repliesByParent.get(row.id) ?? [];
    return node;
  });

  return {
    items,
    totalCount: totalRow?.count ?? 0,
    topLevelCount: topLevelRow?.count ?? 0,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
  };
}

export async function createVideoComment(
  publicId: string,
  user: User,
  input: { body: string; parentId?: number | null }
): Promise<{ comment: CommentNode; totalCount: number }> {
  const { video } = await assertAccessibleVideo(publicId, user);
  const db = await getDb();

  let resolvedParentId: number | null = null;
  if (input.parentId !== undefined && input.parentId !== null) {
    const parentRows = await db
      .select()
      .from(comments)
      .where(eq(comments.id, input.parentId))
      .limit(1);
    const parent = parentRows[0];
    if (!parent || parent.videoId !== video.id) {
      throw new SocialError("BAD_REQUEST", "Parent comment was not found on this video.");
    }
    // Flatten reply-to-reply onto the root thread comment so threads stay 1-level deep.
    resolvedParentId = parent.parentId ?? parent.id;
  }

  const now = new Date();
  const [created] = await db
    .insert(comments)
    .values({
      videoId: video.id,
      userId: user.id,
      parentId: resolvedParentId,
      body: input.body.trim(),
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!created) {
    throw new Error("Failed to insert comment.");
  }

  const authorRows = await db
    .select({
      userName: users.name,
      channelName: channels.displayName,
      channelHandle: channels.handle,
      channelAvatarUrl: channels.avatarUrl,
    })
    .from(users)
    .leftJoin(channels, eq(users.id, channels.userId))
    .where(eq(users.id, user.id))
    .limit(1);

  const [totalRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(comments)
    .where(eq(comments.videoId, video.id));

  const author = authorRows[0];
  const node = mapCommentRow(
    {
      id: created.id,
      parentId: created.parentId,
      body: created.body,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      userId: created.userId,
      userName: author?.userName ?? user.name,
      channelName: author?.channelName ?? null,
      channelHandle: author?.channelHandle ?? null,
      channelAvatarUrl: author?.channelAvatarUrl ?? null,
    },
    user
  );

  return { comment: node, totalCount: totalRow?.count ?? 1 };
}

export async function updateVideoComment(
  commentId: number,
  user: User,
  body: string
): Promise<CommentNode> {
  const db = await getDb();
  const rows = await db
    .select({
      comment: comments,
      video: videos,
    })
    .from(comments)
    .innerJoin(videos, eq(comments.videoId, videos.id))
    .where(eq(comments.id, commentId))
    .limit(1);

  const match = rows[0];
  if (!match) {
    throw new SocialError("NOT_FOUND", "Comment not found.");
  }

  if (match.comment.userId !== user.id) {
    throw new SocialError("FORBIDDEN", "You can only edit your own comments.");
  }

  if (match.video.status === "blocked") {
    throw new SocialError("FORBIDDEN", "This video is unavailable.");
  }

  const isVideoOwner = match.video.userId === user.id || user.role === "admin";
  if ((match.video.visibility === "private" || match.video.status !== "ready") && !isVideoOwner) {
    throw new SocialError("FORBIDDEN", "This video is unavailable.");
  }

  const now = new Date();
  const [updated] = await db
    .update(comments)
    .set({ body: body.trim(), updatedAt: now })
    .where(eq(comments.id, commentId))
    .returning();

  if (!updated) throw new SocialError("NOT_FOUND", "Comment not found.");

  const authorRows = await db
    .select({
      userName: users.name,
      channelName: channels.displayName,
      channelHandle: channels.handle,
      channelAvatarUrl: channels.avatarUrl,
    })
    .from(users)
    .leftJoin(channels, eq(users.id, channels.userId))
    .where(eq(users.id, updated.userId))
    .limit(1);

  const author = authorRows[0];
  return mapCommentRow(
    {
      id: updated.id,
      parentId: updated.parentId,
      body: updated.body,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
      userId: updated.userId,
      userName: author?.userName ?? user.name,
      channelName: author?.channelName ?? null,
      channelHandle: author?.channelHandle ?? null,
      channelAvatarUrl: author?.channelAvatarUrl ?? null,
    },
    user
  );
}

export async function deleteVideoComment(
  commentId: number,
  user: User
): Promise<{ deletedCount: number; videoId: number; totalCount: number }> {
  const db = await getDb();

  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(comments)
      .where(eq(comments.id, commentId))
      .limit(1)
      .all()[0];

    if (!existing) {
      throw new SocialError("NOT_FOUND", "Comment not found.");
    }

    if (existing.userId !== user.id && user.role !== "admin") {
      throw new SocialError(
        "FORBIDDEN",
        "Only the comment owner or an administrator can delete this comment."
      );
    }

    const deletedReplies = tx
      .delete(comments)
      .where(eq(comments.parentId, commentId))
      .returning({ id: comments.id })
      .all();

    const deletedMain = tx
      .delete(comments)
      .where(eq(comments.id, commentId))
      .returning({ id: comments.id })
      .all();

    const [totalRow] = tx
      .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
      .from(comments)
      .where(eq(comments.videoId, existing.videoId))
      .all();

    return {
      deletedCount: deletedReplies.length + deletedMain.length,
      videoId: existing.videoId,
      totalCount: totalRow?.count ?? 0,
    };
  });
}

// ============================================================================
// Channel Subscriptions & Subscribed Feed
// ============================================================================

async function resolveChannelOrThrow(handle: string) {
  const db = await getDb();
  const normalized = normalizeHandle(handle);
  if (!normalized) {
    throw new SocialError("NOT_FOUND", "Channel not found.");
  }
  const rows = await db
    .select()
    .from(channels)
    .where(eq(channels.handle, normalized))
    .limit(1);
  const channel = rows[0];
  if (!channel) {
    throw new SocialError("NOT_FOUND", "Channel not found.");
  }
  return channel;
}

export async function getChannelSubscriptionState(
  channelHandle: string,
  viewer: User | null
): Promise<{ subscriberCount: number; isSubscribed: boolean; isOwnChannel: boolean }> {
  const channel = await resolveChannelOrThrow(channelHandle);
  const db = await getDb();

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(subscriptions)
    .where(eq(subscriptions.channelUserId, channel.userId));

  let isSubscribed = false;
  if (viewer && viewer.id !== channel.userId) {
    const subRow = await db
      .select({ subscriberId: subscriptions.subscriberId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.subscriberId, viewer.id),
          eq(subscriptions.channelUserId, channel.userId)
        )
      )
      .limit(1);
    isSubscribed = subRow.length > 0;
  }

  return {
    subscriberCount: countRow?.count ?? 0,
    isSubscribed,
    isOwnChannel: Boolean(viewer && viewer.id === channel.userId),
  };
}

export async function subscribeToChannel(
  subscriber: User,
  channelHandle: string
): Promise<{ subscriberCount: number; isSubscribed: boolean; isOwnChannel: boolean }> {
  const channel = await resolveChannelOrThrow(channelHandle);
  if (channel.userId === subscriber.id) {
    throw new SocialError("BAD_REQUEST", "You cannot subscribe to your own channel.");
  }

  const db = await getDb();
  await db
    .insert(subscriptions)
    .values({
      subscriberId: subscriber.id,
      channelUserId: channel.userId,
      createdAt: new Date(),
    })
    .onConflictDoNothing();

  return getChannelSubscriptionState(channel.handle, subscriber);
}

export async function unsubscribeFromChannel(
  subscriber: User,
  channelHandle: string
): Promise<{ subscriberCount: number; isSubscribed: boolean; isOwnChannel: boolean }> {
  const channel = await resolveChannelOrThrow(channelHandle);
  const db = await getDb();

  await db
    .delete(subscriptions)
    .where(
      and(
        eq(subscriptions.subscriberId, subscriber.id),
        eq(subscriptions.channelUserId, channel.userId)
      )
    );

  return getChannelSubscriptionState(channel.handle, subscriber);
}

export interface PublicSubscriberInfo {
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  subscribedAt: Date;
}

export async function listChannelSubscribers(
  channelHandle: string,
  viewer: User,
  options: { limit?: number; offset?: number } = {}
): Promise<{
  items: PublicSubscriberInfo[];
  totalCount: number;
  hasMore: boolean;
}> {
  const channel = await resolveChannelOrThrow(channelHandle);
  if (channel.userId !== viewer.id && viewer.role !== "admin") {
    throw new SocialError(
      "FORBIDDEN",
      "Only the channel owner or an administrator can view the subscriber list."
    );
  }

  const db = await getDb();
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));
  const offset = Math.max(0, options.offset ?? 0);

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(subscriptions)
    .where(eq(subscriptions.channelUserId, channel.userId));

  // Select ONLY public display fields—never email, openId, or credentials.
  const rows = await db
    .select({
      userName: users.name,
      channelName: channels.displayName,
      channelHandle: channels.handle,
      channelAvatarUrl: channels.avatarUrl,
      subscribedAt: subscriptions.createdAt,
    })
    .from(subscriptions)
    .innerJoin(users, eq(subscriptions.subscriberId, users.id))
    .leftJoin(channels, eq(subscriptions.subscriberId, channels.userId))
    .where(eq(subscriptions.channelUserId, channel.userId))
    .orderBy(desc(subscriptions.createdAt))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  return {
    items: pageRows.map((row) => ({
      displayName: row.channelName || row.userName || "MyTube Member",
      handle: row.channelHandle,
      avatarUrl: row.channelAvatarUrl,
      subscribedAt: row.subscribedAt,
    })),
    totalCount: countRow?.count ?? 0,
    hasMore,
  };
}

export interface SubscribedChannelSummary {
  channelId: number;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  subscriberCount: number;
  subscribedAt: Date;
}

export async function listUserSubscribedChannels(
  subscriberId: number
): Promise<SubscribedChannelSummary[]> {
  const db = await getDb();
  return db
    .select({
      channelId: channels.id,
      handle: channels.handle,
      displayName: channels.displayName,
      avatarUrl: channels.avatarUrl,
      subscriberCount: sql<number>`(SELECT COUNT(*) FROM subscriptions s2 WHERE s2.channelUserId = ${channels.userId})`.mapWith(
        Number
      ),
      subscribedAt: subscriptions.createdAt,
    })
    .from(subscriptions)
    .innerJoin(channels, eq(subscriptions.channelUserId, channels.userId))
    .where(eq(subscriptions.subscriberId, subscriberId))
    .orderBy(desc(subscriptions.createdAt));
}

export async function listSubscribedFeed(
  subscriberId: number,
  options: { limit?: number; offset?: number } = {}
): Promise<{
  items: VideoWithChannel[];
  totalCount: number;
  hasMore: boolean;
  nextOffset: number | null;
}> {
  const db = await getDb();
  const limit = Math.min(50, Math.max(1, options.limit ?? 12));
  const offset = Math.max(0, options.offset ?? 0);

  const subscribedFilter = and(
    eq(videos.visibility, "public"),
    eq(videos.status, "ready"),
    sql`${videos.userId} IN (SELECT channelUserId FROM subscriptions WHERE subscriberId = ${subscriberId})`
  );

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(videos)
    .where(subscribedFilter);

  const rows = await db
    .select(videoWithChannelSelection())
    .from(videos)
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .leftJoin(categories, eq(videos.categoryId, categories.id))
    .where(subscribedFilter)
    .orderBy(desc(videos.createdAt), desc(videos.id))
    .limit(limit + 1)
    .offset(offset);

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;

  return {
    items,
    totalCount: countRow?.count ?? 0,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
  };
}
