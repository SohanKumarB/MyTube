import { and, asc, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  categories,
  channels,
  playlistItems,
  playlists,
  videos,
  watchHistory,
  type User,
} from "../drizzle/schema";
import { normalizeHandle } from "./_core/localAuth";
import {
  escapeSqlLikePattern,
  getDb,
  videoWithChannelSelection,
  type AppDatabase,
  type VideoWithChannel,
} from "./db";
import { assertAccessibleVideo, SocialError } from "./socialDb";

type Playlist = typeof playlists.$inferSelect;

export interface PlaylistChannelMeta {
  handle: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface PlaylistSummary {
  publicId: string;
  title: string;
  description: string | null;
  visibility: "public" | "unlisted" | "private";
  videoCount: number;
  thumbnailUrl: string | null;
  isOwner: boolean;
  channel: PlaylistChannelMeta | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlaylistItemView {
  id: number;
  position: number;
  addedAt: Date;
  video: VideoWithChannel;
}

export interface PlaylistDetail extends PlaylistSummary {
  items: PlaylistItemView[];
}

export interface WatchLaterItemView {
  id: number;
  addedAt: Date;
  video: VideoWithChannel;
}

export interface WatchHistoryItemView {
  id: number;
  progressSeconds: number;
  watchedAt: Date;
  video: VideoWithChannel;
}

function ownerAccessibleVideoFilter(userId: number) {
  return or(
    and(eq(videos.userId, userId), ne(videos.status, "blocked")),
    and(eq(videos.status, "ready"), ne(videos.visibility, "private"))
  );
}

function publicPlaylistVideoFilter() {
  return and(eq(videos.status, "ready"), eq(videos.visibility, "public"));
}

function formatPlaylistSummary(
  playlist: Playlist,
  stats: { videoCount: number; thumbnailUrl: string | null },
  channel: PlaylistChannelMeta | null,
  isOwner: boolean
): PlaylistSummary {
  return {
    publicId: playlist.publicId,
    title: playlist.title,
    description: playlist.description,
    visibility: playlist.visibility,
    videoCount: stats.videoCount,
    thumbnailUrl: stats.thumbnailUrl,
    isOwner,
    channel,
    createdAt: playlist.createdAt,
    updatedAt: playlist.updatedAt,
  };
}

function ensureWatchLaterPlaylistSync(
  txOrDb: Pick<AppDatabase, "select" | "insert">,
  userId: number
): Playlist {
  const existing = txOrDb
    .select()
    .from(playlists)
    .where(and(eq(playlists.userId, userId), eq(playlists.isSystemWatchLater, true)))
    .limit(1)
    .all()[0];

  if (existing) {
    return existing;
  }

  const now = new Date();
  txOrDb
    .insert(playlists)
    .values({
      publicId: `wl_${nanoid(10)}`,
      userId,
      title: "Watch Later",
      description: "Saved videos to watch later",
      visibility: "private",
      isSystemWatchLater: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run();

  const created = txOrDb
    .select()
    .from(playlists)
    .where(and(eq(playlists.userId, userId), eq(playlists.isSystemWatchLater, true)))
    .limit(1)
    .all()[0];

  if (!created) {
    throw new SocialError("BAD_REQUEST", "Could not initialize Watch Later queue.");
  }
  return created;
}

async function getPlaylistItemStatsMap(
  playlistIds: number[],
  viewerUserId: number | null,
  ownerView: boolean
): Promise<Map<number, { videoCount: number; thumbnailUrl: string | null }>> {
  const stats = new Map<number, { videoCount: number; thumbnailUrl: string | null }>();
  if (playlistIds.length === 0) return stats;

  const db = await getDb();
  const visibilityFilter =
    ownerView && viewerUserId !== null
      ? ownerAccessibleVideoFilter(viewerUserId)
      : publicPlaylistVideoFilter();

  const rows = await db
    .select({
      playlistId: playlistItems.playlistId,
      thumbnailUrl: videos.thumbnailUrl,
      position: playlistItems.position,
      itemId: playlistItems.id,
    })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .where(and(inArray(playlistItems.playlistId, playlistIds), visibilityFilter))
    .orderBy(asc(playlistItems.position), asc(playlistItems.id));

  for (const row of rows) {
    const prev = stats.get(row.playlistId) ?? { videoCount: 0, thumbnailUrl: null };
    stats.set(row.playlistId, {
      videoCount: prev.videoCount + 1,
      thumbnailUrl: prev.thumbnailUrl ?? row.thumbnailUrl ?? null,
    });
  }

  return stats;
}

// ============================================================================
// Playlists
// ============================================================================

export async function listUserPlaylists(userId: number): Promise<PlaylistSummary[]> {
  const db = await getDb();
  const rows = await db
    .select({
      playlist: playlists,
      channelHandle: channels.handle,
      channelName: channels.displayName,
      channelAvatarUrl: channels.avatarUrl,
    })
    .from(playlists)
    .leftJoin(channels, eq(playlists.userId, channels.userId))
    .where(and(eq(playlists.userId, userId), eq(playlists.isSystemWatchLater, false)))
    .orderBy(desc(playlists.updatedAt), desc(playlists.id));

  const statsMap = await getPlaylistItemStatsMap(
    rows.map((r) => r.playlist.id),
    userId,
    true
  );

  return rows.map((row) =>
    formatPlaylistSummary(
      row.playlist,
      statsMap.get(row.playlist.id) ?? { videoCount: 0, thumbnailUrl: null },
      row.channelHandle
        ? {
            handle: row.channelHandle,
            displayName: row.channelName ?? row.channelHandle,
            avatarUrl: row.channelAvatarUrl,
          }
        : null,
      true
    )
  );
}

export async function listPublicChannelPlaylists(
  channelHandle: string
): Promise<PlaylistSummary[]> {
  const normalized = normalizeHandle(channelHandle);
  if (!normalized) return [];

  const db = await getDb();
  const channelRows = await db
    .select()
    .from(channels)
    .where(eq(channels.handle, normalized))
    .limit(1);
  const channel = channelRows[0];
  if (!channel) return [];

  const rows = await db
    .select()
    .from(playlists)
    .where(
      and(
        eq(playlists.userId, channel.userId),
        eq(playlists.isSystemWatchLater, false),
        eq(playlists.visibility, "public")
      )
    )
    .orderBy(desc(playlists.updatedAt), desc(playlists.id));

  const statsMap = await getPlaylistItemStatsMap(
    rows.map((p) => p.id),
    null,
    false
  );

  const channelMeta: PlaylistChannelMeta = {
    handle: channel.handle,
    displayName: channel.displayName,
    avatarUrl: channel.avatarUrl,
  };

  return rows.map((playlist) =>
    formatPlaylistSummary(
      playlist,
      statsMap.get(playlist.id) ?? { videoCount: 0, thumbnailUrl: null },
      channelMeta,
      false
    )
  );
}

export async function getUserSaveStateForVideo(
  user: User,
  videoPublicId: string
): Promise<{
  inWatchLater: boolean;
  playlists: Array<{
    publicId: string;
    title: string;
    visibility: "public" | "unlisted" | "private";
    containsVideo: boolean;
    videoCount: number;
  }>;
}> {
  const { video } = await assertAccessibleVideo(videoPublicId, user);
  const db = await getDb();

  const userPlaylists = await listUserPlaylists(user.id);
  const memberRows = await db
    .select({
      playlistId: playlistItems.playlistId,
      isSystemWatchLater: playlists.isSystemWatchLater,
      playlistPublicId: playlists.publicId,
    })
    .from(playlistItems)
    .innerJoin(playlists, eq(playlistItems.playlistId, playlists.id))
    .where(and(eq(playlists.userId, user.id), eq(playlistItems.videoId, video.id)));

  let inWatchLater = false;
  const containingPublicIds = new Set<string>();
  for (const row of memberRows) {
    if (row.isSystemWatchLater) {
      inWatchLater = true;
    } else {
      containingPublicIds.add(row.playlistPublicId);
    }
  }

  return {
    inWatchLater,
    playlists: userPlaylists.map((p) => ({
      publicId: p.publicId,
      title: p.title,
      visibility: p.visibility,
      containsVideo: containingPublicIds.has(p.publicId),
      videoCount: p.videoCount,
    })),
  };
}

export async function createPlaylist(
  user: User,
  input: {
    title: string;
    description?: string | null;
    visibility?: "public" | "private";
  }
): Promise<PlaylistSummary> {
  const db = await getDb();
  const now = new Date();
  const publicId = `pl_${nanoid(11)}`;

  const [created] = await db
    .insert(playlists)
    .values({
      publicId,
      userId: user.id,
      title: input.title.trim(),
      description: input.description?.trim() || null,
      visibility: input.visibility ?? "private",
      isSystemWatchLater: false,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const channelRows = await db
    .select({
      handle: channels.handle,
      displayName: channels.displayName,
      avatarUrl: channels.avatarUrl,
    })
    .from(channels)
    .where(eq(channels.userId, user.id))
    .limit(1);

  return formatPlaylistSummary(
    created,
    { videoCount: 0, thumbnailUrl: null },
    channelRows[0] ?? null,
    true
  );
}

export async function updatePlaylist(
  playlistPublicId: string,
  user: User,
  input: {
    title?: string;
    description?: string | null;
    visibility?: "public" | "private";
  }
): Promise<PlaylistSummary> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(playlists)
    .where(eq(playlists.publicId, playlistPublicId))
    .limit(1);

  const existing = rows[0];
  if (!existing || existing.isSystemWatchLater) {
    throw new SocialError("NOT_FOUND", "Playlist not found.");
  }
  if (existing.userId !== user.id) {
    throw new SocialError("FORBIDDEN", "Only the playlist owner can edit this playlist.");
  }

  const updates: Partial<typeof playlists.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.title !== undefined) updates.title = input.title.trim();
  if (input.description !== undefined) updates.description = input.description?.trim() || null;
  if (input.visibility !== undefined) updates.visibility = input.visibility;

  const [updated] = await db
    .update(playlists)
    .set(updates)
    .where(and(eq(playlists.id, existing.id), eq(playlists.userId, user.id)))
    .returning();

  const statsMap = await getPlaylistItemStatsMap([updated.id], user.id, true);
  const channelRows = await db
    .select({
      handle: channels.handle,
      displayName: channels.displayName,
      avatarUrl: channels.avatarUrl,
    })
    .from(channels)
    .where(eq(channels.userId, user.id))
    .limit(1);

  return formatPlaylistSummary(
    updated,
    statsMap.get(updated.id) ?? { videoCount: 0, thumbnailUrl: null },
    channelRows[0] ?? null,
    true
  );
}

export async function deletePlaylist(
  playlistPublicId: string,
  user: User
): Promise<{ deleted: true; publicId: string }> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(playlists)
    .where(eq(playlists.publicId, playlistPublicId))
    .limit(1);

  const existing = rows[0];
  if (!existing || existing.isSystemWatchLater) {
    throw new SocialError("NOT_FOUND", "Playlist not found.");
  }
  if (existing.userId !== user.id) {
    throw new SocialError("FORBIDDEN", "Only the playlist owner can delete this playlist.");
  }

  await db
    .delete(playlists)
    .where(and(eq(playlists.id, existing.id), eq(playlists.userId, user.id)));

  return { deleted: true, publicId: existing.publicId };
}

export async function getPlaylistDetail(
  playlistPublicId: string,
  viewer: User | null
): Promise<PlaylistDetail> {
  const db = await getDb();
  const rows = await db
    .select({
      playlist: playlists,
      channelHandle: channels.handle,
      channelName: channels.displayName,
      channelAvatarUrl: channels.avatarUrl,
    })
    .from(playlists)
    .leftJoin(channels, eq(playlists.userId, channels.userId))
    .where(eq(playlists.publicId, playlistPublicId))
    .limit(1);

  const found = rows[0];
  if (!found || found.playlist.isSystemWatchLater) {
    throw new SocialError("NOT_FOUND", "Playlist not found.");
  }

  const isOwner = Boolean(viewer && viewer.id === found.playlist.userId);
  if (found.playlist.visibility === "private" && !isOwner) {
    throw new SocialError("FORBIDDEN", "This playlist is private.");
  }

  const videoFilter =
    isOwner && viewer ? ownerAccessibleVideoFilter(viewer.id) : publicPlaylistVideoFilter();

  const itemRows = await db
    .select({
      itemId: playlistItems.id,
      position: playlistItems.position,
      addedAt: playlistItems.addedAt,
      video: videoWithChannelSelection(),
    })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .leftJoin(categories, eq(videos.categoryId, categories.id))
    .where(and(eq(playlistItems.playlistId, found.playlist.id), videoFilter))
    .orderBy(asc(playlistItems.position), asc(playlistItems.id));

  const items: PlaylistItemView[] = itemRows.map((r) => ({
    id: r.itemId,
    position: r.position,
    addedAt: r.addedAt,
    video: r.video,
  }));

  const channelMeta: PlaylistChannelMeta | null = found.channelHandle
    ? {
        handle: found.channelHandle,
        displayName: found.channelName ?? found.channelHandle,
        avatarUrl: found.channelAvatarUrl,
      }
    : null;

  return {
    ...formatPlaylistSummary(
      found.playlist,
      {
        videoCount: items.length,
        thumbnailUrl: items[0]?.video.thumbnailUrl ?? null,
      },
      channelMeta,
      isOwner
    ),
    items,
  };
}

export async function addVideoToPlaylist(
  playlistPublicId: string,
  videoPublicId: string,
  user: User
): Promise<{ added: boolean; alreadyPresent: boolean; playlistPublicId: string; videoPublicId: string }> {
  const { video } = await assertAccessibleVideo(videoPublicId, user);
  const db = await getDb();
  const now = new Date();

  return db.transaction((tx) => {
    const playlist = tx
      .select()
      .from(playlists)
      .where(eq(playlists.publicId, playlistPublicId))
      .limit(1)
      .all()[0];

    if (!playlist || playlist.isSystemWatchLater) {
      throw new SocialError("NOT_FOUND", "Playlist not found.");
    }
    if (playlist.userId !== user.id) {
      throw new SocialError("FORBIDDEN", "Only the playlist owner can add videos.");
    }

    const existingItem = tx
      .select({ id: playlistItems.id })
      .from(playlistItems)
      .where(and(eq(playlistItems.playlistId, playlist.id), eq(playlistItems.videoId, video.id)))
      .limit(1)
      .all()[0];

    if (existingItem) {
      return {
        added: false,
        alreadyPresent: true,
        playlistPublicId: playlist.publicId,
        videoPublicId: video.publicId,
      };
    }

    const maxPosRow = tx
      .select({ maxPos: sql<number>`COALESCE(MAX(${playlistItems.position}), -1)`.mapWith(Number) })
      .from(playlistItems)
      .where(eq(playlistItems.playlistId, playlist.id))
      .all()[0];

    const nextPosition = (maxPosRow?.maxPos ?? -1) + 1;

    tx.insert(playlistItems)
      .values({
        playlistId: playlist.id,
        videoId: video.id,
        position: nextPosition,
        addedAt: now,
      })
      .run();

    tx.update(playlists)
      .set({ updatedAt: now })
      .where(eq(playlists.id, playlist.id))
      .run();

    return {
      added: true,
      alreadyPresent: false,
      playlistPublicId: playlist.publicId,
      videoPublicId: video.publicId,
    };
  });
}

export async function removeVideoFromPlaylist(
  playlistPublicId: string,
  videoPublicId: string,
  user: User
): Promise<{ removed: boolean; playlistPublicId: string; videoPublicId: string }> {
  const db = await getDb();
  const now = new Date();

  return db.transaction((tx) => {
    const playlist = tx
      .select()
      .from(playlists)
      .where(eq(playlists.publicId, playlistPublicId))
      .limit(1)
      .all()[0];

    if (!playlist || playlist.isSystemWatchLater) {
      throw new SocialError("NOT_FOUND", "Playlist not found.");
    }
    if (playlist.userId !== user.id) {
      throw new SocialError("FORBIDDEN", "Only the playlist owner can remove videos.");
    }

    const video = tx
      .select({ id: videos.id, publicId: videos.publicId })
      .from(videos)
      .where(eq(videos.publicId, videoPublicId))
      .limit(1)
      .all()[0];

    if (!video) {
      return { removed: false, playlistPublicId: playlist.publicId, videoPublicId };
    }

    const result = tx
      .delete(playlistItems)
      .where(and(eq(playlistItems.playlistId, playlist.id), eq(playlistItems.videoId, video.id)))
      .run();

    if (result.changes > 0) {
      const remaining = tx
        .select({ id: playlistItems.id })
        .from(playlistItems)
        .where(eq(playlistItems.playlistId, playlist.id))
        .orderBy(asc(playlistItems.position), asc(playlistItems.id))
        .all();

      for (let i = 0; i < remaining.length; i += 1) {
        tx.update(playlistItems)
          .set({ position: i })
          .where(eq(playlistItems.id, remaining[i]!.id))
          .run();
      }

      tx.update(playlists)
        .set({ updatedAt: now })
        .where(eq(playlists.id, playlist.id))
        .run();
    }

    return {
      removed: result.changes > 0,
      playlistPublicId: playlist.publicId,
      videoPublicId: video.publicId,
    };
  });
}

export async function reorderPlaylistItems(
  playlistPublicId: string,
  orderedVideoPublicIds: string[],
  user: User
): Promise<{ reordered: true; count: number }> {
  const uniqueIds = new Set(orderedVideoPublicIds);
  if (uniqueIds.size !== orderedVideoPublicIds.length) {
    throw new SocialError("BAD_REQUEST", "Duplicate video entries in reorder request.");
  }

  const db = await getDb();
  const now = new Date();

  return db.transaction((tx) => {
    const playlist = tx
      .select()
      .from(playlists)
      .where(eq(playlists.publicId, playlistPublicId))
      .limit(1)
      .all()[0];

    if (!playlist || playlist.isSystemWatchLater) {
      throw new SocialError("NOT_FOUND", "Playlist not found.");
    }
    if (playlist.userId !== user.id) {
      throw new SocialError("FORBIDDEN", "Only the playlist owner can reorder this playlist.");
    }

    const currentRows = tx
      .select({
        itemId: playlistItems.id,
        videoPublicId: videos.publicId,
      })
      .from(playlistItems)
      .innerJoin(videos, eq(playlistItems.videoId, videos.id))
      .where(eq(playlistItems.playlistId, playlist.id))
      .orderBy(asc(playlistItems.position), asc(playlistItems.id))
      .all();

    if (currentRows.length !== orderedVideoPublicIds.length) {
      throw new SocialError(
        "BAD_REQUEST",
        "Playlist items changed while reordering; please refresh and try again."
      );
    }

    const byVideoPublicId = new Map<string, number>();
    for (const row of currentRows) {
      byVideoPublicId.set(row.videoPublicId, row.itemId);
    }

    for (const vId of orderedVideoPublicIds) {
      if (!byVideoPublicId.has(vId)) {
        throw new SocialError(
          "BAD_REQUEST",
          "Reorder payload does not match current playlist items."
        );
      }
    }

    for (let position = 0; position < orderedVideoPublicIds.length; position += 1) {
      const itemId = byVideoPublicId.get(orderedVideoPublicIds[position]!)!;
      tx.update(playlistItems)
        .set({ position })
        .where(and(eq(playlistItems.id, itemId), eq(playlistItems.playlistId, playlist.id)))
        .run();
    }

    tx.update(playlists)
      .set({ updatedAt: now })
      .where(eq(playlists.id, playlist.id))
      .run();

    return { reordered: true as const, count: orderedVideoPublicIds.length };
  });
}

// ============================================================================
// Watch Later (Private System Playlist)
// ============================================================================

export async function listWatchLaterVideoIds(userId: number): Promise<string[]> {
  const db = await getDb();
  const wl = await db
    .select({ id: playlists.id })
    .from(playlists)
    .where(and(eq(playlists.userId, userId), eq(playlists.isSystemWatchLater, true)))
    .limit(1);

  if (!wl[0]) return [];

  const rows = await db
    .select({ publicId: videos.publicId })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .where(and(eq(playlistItems.playlistId, wl[0].id), ownerAccessibleVideoFilter(userId)));

  return rows.map((r) => r.publicId);
}

export async function saveToWatchLater(
  user: User,
  videoPublicId: string
): Promise<{ saved: true; alreadyPresent: boolean; videoPublicId: string }> {
  const { video } = await assertAccessibleVideo(videoPublicId, user);
  const db = await getDb();
  const now = new Date();

  return db.transaction((tx) => {
    const wl = ensureWatchLaterPlaylistSync(tx, user.id);

    const existing = tx
      .select({ id: playlistItems.id })
      .from(playlistItems)
      .where(and(eq(playlistItems.playlistId, wl.id), eq(playlistItems.videoId, video.id)))
      .limit(1)
      .all()[0];

    if (existing) {
      return { saved: true as const, alreadyPresent: true, videoPublicId: video.publicId };
    }

    const maxPosRow = tx
      .select({ maxPos: sql<number>`COALESCE(MAX(${playlistItems.position}), -1)`.mapWith(Number) })
      .from(playlistItems)
      .where(eq(playlistItems.playlistId, wl.id))
      .all()[0];

    tx.insert(playlistItems)
      .values({
        playlistId: wl.id,
        videoId: video.id,
        position: (maxPosRow?.maxPos ?? -1) + 1,
        addedAt: now,
      })
      .run();

    tx.update(playlists)
      .set({ updatedAt: now })
      .where(eq(playlists.id, wl.id))
      .run();

    return { saved: true as const, alreadyPresent: false, videoPublicId: video.publicId };
  });
}

export async function removeFromWatchLater(
  userId: number,
  videoPublicId: string
): Promise<{ saved: false; removed: boolean; videoPublicId: string }> {
  const db = await getDb();
  const now = new Date();

  return db.transaction((tx) => {
    const wl = tx
      .select({ id: playlists.id })
      .from(playlists)
      .where(and(eq(playlists.userId, userId), eq(playlists.isSystemWatchLater, true)))
      .limit(1)
      .all()[0];

    if (!wl) {
      return { saved: false as const, removed: false, videoPublicId };
    }

    const video = tx
      .select({ id: videos.id, publicId: videos.publicId })
      .from(videos)
      .where(eq(videos.publicId, videoPublicId))
      .limit(1)
      .all()[0];

    if (!video) {
      return { saved: false as const, removed: false, videoPublicId };
    }

    const res = tx
      .delete(playlistItems)
      .where(and(eq(playlistItems.playlistId, wl.id), eq(playlistItems.videoId, video.id)))
      .run();

    if (res.changes > 0) {
      tx.update(playlists)
        .set({ updatedAt: now })
        .where(eq(playlists.id, wl.id))
        .run();
    }

    return { saved: false as const, removed: res.changes > 0, videoPublicId: video.publicId };
  });
}

export async function listWatchLater(
  user: User,
  options: { limit?: number; offset?: number } = {}
): Promise<{
  items: WatchLaterItemView[];
  totalCount: number;
  hasMore: boolean;
  nextOffset: number | null;
}> {
  const db = await getDb();
  const wl = await db
    .select({ id: playlists.id })
    .from(playlists)
    .where(and(eq(playlists.userId, user.id), eq(playlists.isSystemWatchLater, true)))
    .limit(1);

  if (!wl[0]) {
    return { items: [], totalCount: 0, hasMore: false, nextOffset: null };
  }

  const limit = Math.min(50, Math.max(1, options.limit ?? 12));
  const offset = Math.max(0, options.offset ?? 0);

  const whereClause = and(
    eq(playlistItems.playlistId, wl[0].id),
    ownerAccessibleVideoFilter(user.id)
  );

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .where(whereClause);

  const rows = await db
    .select({
      id: playlistItems.id,
      addedAt: playlistItems.addedAt,
      video: videoWithChannelSelection(),
    })
    .from(playlistItems)
    .innerJoin(videos, eq(playlistItems.videoId, videos.id))
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .leftJoin(categories, eq(videos.categoryId, categories.id))
    .where(whereClause)
    .orderBy(desc(playlistItems.addedAt), desc(playlistItems.id))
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

// ============================================================================
// Watch History
// ============================================================================

export async function recordWatchHistory(
  user: User,
  videoPublicId: string,
  progressSeconds?: number
): Promise<{ recorded: true; videoPublicId: string; watchedAt: Date; progressSeconds: number }> {
  const { video } = await assertAccessibleVideo(videoPublicId, user);
  const db = await getDb();
  const now = new Date();
  const safeProgress =
    progressSeconds !== undefined && Number.isFinite(progressSeconds)
      ? Math.max(0, Math.floor(progressSeconds))
      : undefined;

  await db
    .insert(watchHistory)
    .values({
      userId: user.id,
      videoId: video.id,
      progressSeconds: safeProgress ?? 0,
      watchedAt: now,
    })
    .onConflictDoUpdate({
      target: [watchHistory.userId, watchHistory.videoId],
      set: {
        watchedAt: now,
        ...(safeProgress !== undefined && safeProgress > 0
          ? {
              progressSeconds: sql`MAX(${watchHistory.progressSeconds}, ${safeProgress})`,
            }
          : {}),
      },
    });

  const [saved] = await db
    .select({
      watchedAt: watchHistory.watchedAt,
      progressSeconds: watchHistory.progressSeconds,
    })
    .from(watchHistory)
    .where(and(eq(watchHistory.userId, user.id), eq(watchHistory.videoId, video.id)))
    .limit(1);

  return {
    recorded: true,
    videoPublicId: video.publicId,
    watchedAt: saved?.watchedAt ?? now,
    progressSeconds: saved?.progressSeconds ?? 0,
  };
}

export async function listWatchHistory(
  user: User,
  options: { search?: string; limit?: number; offset?: number } = {}
): Promise<{
  items: WatchHistoryItemView[];
  totalCount: number;
  hasMore: boolean;
  nextOffset: number | null;
}> {
  const db = await getDb();
  const limit = Math.min(50, Math.max(1, options.limit ?? 15));
  const offset = Math.max(0, options.offset ?? 0);

  const conditions = [eq(watchHistory.userId, user.id), ownerAccessibleVideoFilter(user.id)];

  const trimmedSearch = options.search?.trim() ?? "";
  if (trimmedSearch.length > 0) {
    const pattern = `%${escapeSqlLikePattern(trimmedSearch)}%`;
    conditions.push(
      sql`(${videos.title} LIKE ${pattern} ESCAPE '\\' OR ${videos.description} LIKE ${pattern} ESCAPE '\\' OR ${channels.displayName} LIKE ${pattern} ESCAPE '\\' OR ${channels.handle} LIKE ${pattern} ESCAPE '\\')`
    );
  }

  const whereClause = and(...conditions);

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(watchHistory)
    .innerJoin(videos, eq(watchHistory.videoId, videos.id))
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .where(whereClause);

  const rows = await db
    .select({
      id: watchHistory.id,
      progressSeconds: watchHistory.progressSeconds,
      watchedAt: watchHistory.watchedAt,
      video: videoWithChannelSelection(),
    })
    .from(watchHistory)
    .innerJoin(videos, eq(watchHistory.videoId, videos.id))
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .leftJoin(categories, eq(videos.categoryId, categories.id))
    .where(whereClause)
    .orderBy(desc(watchHistory.watchedAt), desc(watchHistory.id))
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

export async function removeWatchHistoryEntry(
  userId: number,
  videoPublicId: string
): Promise<{ removed: boolean; videoPublicId: string }> {
  const db = await getDb();
  const videoRows = await db
    .select({ id: videos.id, publicId: videos.publicId })
    .from(videos)
    .where(eq(videos.publicId, videoPublicId))
    .limit(1);

  const video = videoRows[0];
  if (!video) {
    return { removed: false, videoPublicId };
  }

  const result = db
    .delete(watchHistory)
    .where(and(eq(watchHistory.userId, userId), eq(watchHistory.videoId, video.id)))
    .run();

  return { removed: result.changes > 0, videoPublicId: video.publicId };
}

export async function clearWatchHistory(userId: number): Promise<{ deletedCount: number }> {
  const db = await getDb();
  const result = db.delete(watchHistory).where(eq(watchHistory.userId, userId)).run();
  return { deletedCount: result.changes };
}
