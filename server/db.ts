import Database from "better-sqlite3";
import { and, asc, desc, eq, isNull, lte, ne, sql } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { nanoid } from "nanoid";
import fs from "node:fs";
import path from "node:path";
import * as schema from "../drizzle/schema";
import {
  categories,
  channels,
  mediaUploads,
  userCredentials,
  users,
  videoDailyMetrics,
  videos,
  type Channel,
  type InsertUser,
  type MediaUpload,
  type User,
  type Video,
} from "../drizzle/schema";
import { ENV } from "./_core/env";
import { hashPassword, normalizeHandle, verifyPassword } from "./_core/localAuth";
import { deleteMediaFile } from "./mediaStorage";

export type AppDatabase = BetterSQLite3Database<typeof schema>;

let _sqlite: Database.Database | null = null;
let _db: AppDatabase | null = null;
let _currentPath: string | null = null;

const DEFAULT_CATEGORIES = [
  { slug: "education", name: "Education", description: "Courses, tutorials, and deep dives" },
  { slug: "technology", name: "Technology", description: "Software, hardware, and engineering" },
  { slug: "science", name: "Science", description: "Physics, biology, math, and space" },
  { slug: "design", name: "Design", description: "UI/UX, architecture, and creative craft" },
  { slug: "music", name: "Music", description: "Performances, theory, and production" },
  { slug: "gaming", name: "Gaming", description: "Gameplay, commentary, and devlogs" },
  { slug: "productivity", name: "Productivity", description: "Workflows, study systems, and focus" },
  { slug: "podcasts", name: "Podcasts", description: "Long-form conversations and interviews" },
] as const;

function isSqliteUniqueError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = err.code ?? err.cause?.code ?? "";
  const msg = err.message ?? err.cause?.message ?? "";
  return code === "SQLITE_CONSTRAINT_UNIQUE" || msg.includes("UNIQUE constraint failed");
}

function getUniqueConstraintField(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const err = error as { message?: string; cause?: { message?: string } };
  return (err.message ?? err.cause?.message ?? "").toLowerCase();
}

export function resolveSqlitePath(rawUrl: string = ENV.databaseUrl): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return path.resolve(process.cwd(), "data", "mytube.db");
  if (trimmed === ":memory:") return ":memory:";
  const normalized = trimmed.startsWith("file:") ? trimmed.slice(5) : trimmed;
  return path.isAbsolute(normalized) ? normalized : path.resolve(process.cwd(), normalized);
}

function createSqliteConnection(sqlitePath: string): { client: Database.Database; db: AppDatabase } {
  if (sqlitePath !== ":memory:") {
    const dir = path.dirname(sqlitePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const client = new Database(sqlitePath);
  client.pragma("journal_mode = WAL");
  client.pragma("foreign_keys = ON");
  client.pragma("busy_timeout = 5000");
  const db = drizzle(client, { schema });
  return { client, db };
}

export async function getDb(): Promise<AppDatabase> {
  const targetPath = resolveSqlitePath();
  if (!_db || _currentPath !== targetPath) {
    closeDb();
    const { client, db } = createSqliteConnection(targetPath);
    _sqlite = client;
    _db = db;
    _currentPath = targetPath;
  }
  return _db;
}

export function getSqliteClient(): Database.Database | null {
  return _sqlite;
}

export function closeDb(): void {
  if (_sqlite) {
    try {
      _sqlite.close();
    } catch {
      // Ignore close errors during teardown.
    }
  }
  _sqlite = null;
  _db = null;
  _currentPath = null;
}

export async function initializeDatabase(migrationsFolder?: string): Promise<AppDatabase> {
  const db = await getDb();
  const folder = migrationsFolder ?? path.resolve(process.cwd(), "drizzle");

  if (fs.existsSync(path.join(folder, "meta", "_journal.json"))) {
    migrate(db, { migrationsFolder: folder });
  }

  const existingCategories = await db.select({ id: categories.id }).from(categories).limit(1);
  if (existingCategories.length === 0) {
    await db
      .insert(categories)
      .values(DEFAULT_CATEGORIES.map((category) => ({ ...category })))
      .onConflictDoNothing();
  }

  return db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();

  try {
    const now = new Date();
    const values: InsertUser = {
      openId: user.openId,
      lastSignedIn: user.lastSignedIn ?? now,
    };
    const updateSet: Partial<InsertUser> = {
      updatedAt: now,
    };

    if (user.name !== undefined) {
      values.name = user.name ?? null;
      updateSet.name = user.name ?? null;
    }
    if (user.email !== undefined) {
      values.email = user.email ?? null;
      updateSet.email = user.email ?? null;
    }
    if (user.loginMethod !== undefined) {
      values.loginMethod = user.loginMethod ?? null;
      updateSet.loginMethod = user.loginMethod ?? null;
    }
    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (ENV.ownerOpenId && user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }

    await db
      .insert(users)
      .values(values)
      .onConflictDoUpdate({
        target: users.openId,
        set: updateSet,
      });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function listCategories() {
  const db = await getDb();
  return db.select().from(categories).orderBy(asc(categories.id));
}

export async function getCategoryById(id: number) {
  const db = await getDb();
  const rows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  return rows[0] ?? null;
}

// ============================================================================
// Local Authentication & User Credentials
// ============================================================================

function generateUniqueHandleSync(tx: Pick<AppDatabase, "select">, seed: string): string {
  const base = normalizeHandle(seed) || `creator-${nanoid(6).toLowerCase()}`;
  const candidateBase = base.length >= 3 ? base : `${base}-${nanoid(4).toLowerCase()}`;
  let candidate = candidateBase;

  for (let attempt = 0; attempt < 10; attempt++) {
    const existing = tx
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.handle, candidate))
      .limit(1)
      .all();
    if (existing.length === 0) return candidate;
    candidate = `${candidateBase.slice(0, 22)}-${nanoid(5).toLowerCase()}`;
  }
  return `creator-${nanoid(8).toLowerCase()}`;
}

export async function registerLocalUser(input: {
  name: string;
  email: string;
  password: string;
  handle?: string;
}): Promise<{ user: User; channel: Channel }> {
  const db = await getDb();
  const normalizedEmail = input.email.trim().toLowerCase();
  const displayName = input.name.trim();

  if (input.handle && input.handle.trim().length > 0) {
    if (normalizeHandle(input.handle).length < 3) {
      throw new Error("INVALID_HANDLE");
    }
  }

  // Async scrypt runs before entering the synchronous SQLite transaction.
  const passwordHash = await hashPassword(input.password);
  const openId = `local_${nanoid(16)}`;
  const now = new Date();

  try {
    return db.transaction((tx) => {
      const existingEmail = tx
        .select({ id: userCredentials.id })
        .from(userCredentials)
        .where(eq(userCredentials.email, normalizedEmail))
        .limit(1)
        .all();

      if (existingEmail.length > 0) {
        throw new Error("EMAIL_TAKEN");
      }

      let chosenHandle: string;
      if (input.handle && input.handle.trim().length > 0) {
        chosenHandle = normalizeHandle(input.handle);
        const existingHandle = tx
          .select({ id: channels.id })
          .from(channels)
          .where(eq(channels.handle, chosenHandle))
          .limit(1)
          .all();
        if (existingHandle.length > 0) {
          throw new Error("HANDLE_TAKEN");
        }
      } else {
        chosenHandle = generateUniqueHandleSync(tx, displayName || normalizedEmail.split("@")[0]!);
      }

      const [createdUser] = tx
        .insert(users)
        .values({
          openId,
          name: displayName,
          email: normalizedEmail,
          loginMethod: "email",
          role: "user",
          createdAt: now,
          updatedAt: now,
          lastSignedIn: now,
        })
        .returning()
        .all();

      if (!createdUser) {
        throw new Error("Failed to create user record.");
      }

      tx.insert(userCredentials)
        .values({
          userId: createdUser.id,
          email: normalizedEmail,
          passwordHash,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const [createdChannel] = tx
        .insert(channels)
        .values({
          userId: createdUser.id,
          handle: chosenHandle,
          displayName,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .all();

      if (!createdChannel) {
        throw new Error("Failed to create channel record.");
      }

      return { user: createdUser, channel: createdChannel };
    });
  } catch (error) {
    if (isSqliteUniqueError(error)) {
      const msg = getUniqueConstraintField(error);
      if (msg.includes("channels.handle")) throw new Error("HANDLE_TAKEN");
      if (msg.includes("user_credentials.email")) throw new Error("EMAIL_TAKEN");
    }
    throw error;
  }
}

export async function authenticateLocalUser(input: {
  email: string;
  password: string;
}): Promise<{ user: User; channel: Channel | null } | null> {
  const db = await getDb();
  const normalizedEmail = input.email.trim().toLowerCase();

  const rows = await db
    .select({
      cred: userCredentials,
      user: users,
    })
    .from(userCredentials)
    .innerJoin(users, eq(userCredentials.userId, users.id))
    .where(eq(userCredentials.email, normalizedEmail))
    .limit(1);

  const match = rows[0];
  if (!match) return null;

  const isMatch = await verifyPassword(input.password, match.cred.passwordHash);
  if (!isMatch) {
    return null;
  }

  const now = new Date();
  await db
    .update(users)
    .set({ lastSignedIn: now, updatedAt: now })
    .where(eq(users.id, match.user.id));

  const channel = await getChannelByUserId(match.user.id);
  return { user: { ...match.user, lastSignedIn: now }, channel };
}

// ============================================================================
// Media Upload Ownership & Orphan Tracking
// ============================================================================

export async function recordPendingUpload(input: {
  storageKey: string;
  userId: number;
  kind: "video" | "image";
  bucket: "videos" | "thumbnails" | "avatars" | "banners";
  mimeType: string;
  fileSizeBytes: number;
}): Promise<MediaUpload> {
  const db = await getDb();
  const [row] = await db
    .insert(mediaUploads)
    .values({
      storageKey: input.storageKey,
      userId: input.userId,
      kind: input.kind,
      bucket: input.bucket,
      mimeType: input.mimeType,
      fileSizeBytes: input.fileSizeBytes,
      createdAt: new Date(),
    })
    .returning();
  if (!row) throw new Error("Failed to record uploaded media.");
  return row;
}

export async function getMediaUploadByKey(storageKey: string): Promise<MediaUpload | null> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(mediaUploads)
    .where(eq(mediaUploads.storageKey, storageKey))
    .limit(1);
  return rows[0] ?? null;
}

export async function pruneAbandonedMediaUploads(
  maxAgeMs: number = 24 * 60 * 60 * 1000
): Promise<number> {
  const db = await getDb();
  const cutoff = new Date(Date.now() - maxAgeMs);

  const stale = await db
    .select({ id: mediaUploads.id, storageKey: mediaUploads.storageKey })
    .from(mediaUploads)
    .where(and(isNull(mediaUploads.claimedAt), lte(mediaUploads.createdAt, cutoff)));

  if (stale.length === 0) return 0;

  for (const row of stale) {
    await db.delete(mediaUploads).where(eq(mediaUploads.id, row.id));
    await deleteMediaFile(row.storageKey);
  }
  return stale.length;
}

function extractAssetStorageKey(assetUrl: string | null | undefined): string | null {
  if (!assetUrl) return null;
  const match = /^\/api\/media\/asset\/((avatars|banners)\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp))$/.exec(
    assetUrl.trim()
  );
  return match?.[1] ?? null;
}

// ============================================================================
// Channel Management
// ============================================================================

export async function getChannelByUserId(userId: number): Promise<Channel | null> {
  const db = await getDb();
  const rows = await db.select().from(channels).where(eq(channels.userId, userId)).limit(1);
  return rows[0] ?? null;
}

export async function getChannelByHandle(handle: string): Promise<Channel | null> {
  const db = await getDb();
  const normalized = normalizeHandle(handle);
  if (!normalized) return null;
  const rows = await db.select().from(channels).where(eq(channels.handle, normalized)).limit(1);
  return rows[0] ?? null;
}

export async function createChannelForUser(
  userId: number,
  input: { handle: string; displayName: string; bio?: string | null }
): Promise<Channel> {
  const db = await getDb();
  const normalized = normalizeHandle(input.handle);
  if (normalized.length < 3) {
    throw new Error("INVALID_HANDLE");
  }

  try {
    return db.transaction((tx) => {
      const existing = tx
        .select()
        .from(channels)
        .where(eq(channels.userId, userId))
        .limit(1)
        .all();
      if (existing.length > 0) {
        throw new Error("CHANNEL_EXISTS");
      }

      const handleTaken = tx
        .select({ id: channels.id })
        .from(channels)
        .where(eq(channels.handle, normalized))
        .limit(1)
        .all();
      if (handleTaken.length > 0) {
        throw new Error("HANDLE_TAKEN");
      }

      const now = new Date();
      const [created] = tx
        .insert(channels)
        .values({
          userId,
          handle: normalized,
          displayName: input.displayName.trim(),
          bio: input.bio?.trim() || null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .all();

      if (!created) throw new Error("Failed to create channel.");
      return created;
    });
  } catch (error) {
    if (isSqliteUniqueError(error)) {
      const msg = getUniqueConstraintField(error);
      if (msg.includes("channels.userId")) throw new Error("CHANNEL_EXISTS");
      if (msg.includes("channels.handle")) throw new Error("HANDLE_TAKEN");
    }
    throw error;
  }
}

export async function updateChannelForUser(
  userId: number,
  input: {
    handle?: string;
    displayName?: string;
    bio?: string | null;
    avatarUrl?: string | null;
    bannerUrl?: string | null;
  }
): Promise<Channel> {
  const db = await getDb();

  let replacedKeys: string[] = [];
  let updatedChannel: Channel;

  try {
    const result = db.transaction((tx) => {
      const currentRows = tx
        .select()
        .from(channels)
        .where(eq(channels.userId, userId))
        .limit(1)
        .all();
      const current = currentRows[0];
      if (!current) {
        throw new Error("CHANNEL_NOT_FOUND");
      }

      const now = new Date();
      const updates: Partial<typeof channels.$inferInsert> = {
        updatedAt: now,
      };
      const keysToClean: string[] = [];

      if (input.handle !== undefined) {
        const normalized = normalizeHandle(input.handle);
        if (normalized.length < 3) {
          throw new Error("INVALID_HANDLE");
        }
        if (normalized !== current.handle) {
          const taken = tx
            .select({ id: channels.id })
            .from(channels)
            .where(eq(channels.handle, normalized))
            .limit(1)
            .all();
          if (taken.length > 0) {
            throw new Error("HANDLE_TAKEN");
          }
        }
        updates.handle = normalized;
      }

      if (input.displayName !== undefined) {
        updates.displayName = input.displayName.trim();
      }
      if (input.bio !== undefined) {
        updates.bio = input.bio ? input.bio.trim() : null;
      }

      const claimChannelAsset = (
        nextUrl: string | null | undefined,
        currentUrl: string | null,
        expectedBucket: "avatars" | "banners"
      ) => {
        if (nextUrl === undefined) return undefined;
        const normalizedNext = nextUrl ? nextUrl.trim() : null;
        if (normalizedNext === currentUrl) return normalizedNext;

        if (normalizedNext) {
          const nextKey = extractAssetStorageKey(normalizedNext);
          if (!nextKey || !nextKey.startsWith(`${expectedBucket}/`)) {
            throw new Error("INVALID_ASSET");
          }
          const uploadRow = tx
            .select()
            .from(mediaUploads)
            .where(eq(mediaUploads.storageKey, nextKey))
            .limit(1)
            .all()[0];

          if (!uploadRow || uploadRow.userId !== userId || uploadRow.bucket !== expectedBucket) {
            throw new Error("ASSET_FORBIDDEN");
          }
          if (
            uploadRow.claimedAt !== null &&
            uploadRow.claimedByEntity !== `channel:${current.id}`
          ) {
            throw new Error("ASSET_ALREADY_CLAIMED");
          }
          if (uploadRow.claimedAt === null) {
            tx.update(mediaUploads)
              .set({ claimedAt: now, claimedByEntity: `channel:${current.id}` })
              .where(eq(mediaUploads.id, uploadRow.id))
              .run();
          }
        }

        const oldKey = extractAssetStorageKey(currentUrl);
        if (oldKey) {
          tx.delete(mediaUploads).where(eq(mediaUploads.storageKey, oldKey)).run();
          keysToClean.push(oldKey);
        }

        return normalizedNext;
      };

      const nextAvatar = claimChannelAsset(input.avatarUrl, current.avatarUrl, "avatars");
      if (nextAvatar !== undefined) updates.avatarUrl = nextAvatar;

      const nextBanner = claimChannelAsset(input.bannerUrl, current.bannerUrl, "banners");
      if (nextBanner !== undefined) updates.bannerUrl = nextBanner;

      const [updated] = tx
        .update(channels)
        .set(updates)
        .where(eq(channels.id, current.id))
        .returning()
        .all();

      if (!updated) throw new Error("Failed to update channel.");
      return { updated, keysToClean };
    });

    updatedChannel = result.updated;
    replacedKeys = result.keysToClean;
  } catch (error) {
    if (isSqliteUniqueError(error)) {
      const msg = getUniqueConstraintField(error);
      if (msg.includes("channels.handle")) throw new Error("HANDLE_TAKEN");
    }
    throw error;
  }

  for (const oldKey of replacedKeys) {
    await deleteMediaFile(oldKey);
  }

  return updatedChannel;
}

export async function ensureChannelForUser(user: User): Promise<Channel> {
  const existing = await getChannelByUserId(user.id);
  if (existing) return existing;
  const db = await getDb();
  const seed = user.name || user.email?.split("@")[0] || `creator-${user.id}`;
  const handle = generateUniqueHandleSync(db, seed);
  try {
    return await createChannelForUser(user.id, {
      handle,
      displayName: user.name?.trim() || "MyTube Creator",
    });
  } catch (error) {
    if (error instanceof Error && error.message === "CHANNEL_EXISTS") {
      const reloaded = await getChannelByUserId(user.id);
      if (reloaded) return reloaded;
    }
    throw error;
  }
}

// ============================================================================
// Video CRUD & Discovery
// ============================================================================

export interface VideoWithChannel {
  id: number;
  publicId: string;
  userId: number;
  categoryId: number | null;
  categoryName: string | null;
  categorySlug: string | null;
  title: string;
  description: string | null;
  videoUrl: string;
  thumbnailUrl: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  durationSeconds: number;
  visibility: "public" | "unlisted" | "private";
  status: "processing" | "ready" | "blocked";
  viewsCount: number;
  likesCount: number;
  commentsCount: number;
  hasCaptions: boolean;
  createdAt: Date;
  updatedAt: Date;
  channelHandle: string;
  channelName: string;
  channelAvatarUrl: string | null;
}

export function videoWithChannelSelection() {
  return {
    id: videos.id,
    publicId: videos.publicId,
    userId: videos.userId,
    categoryId: videos.categoryId,
    categoryName: categories.name,
    categorySlug: categories.slug,
    title: videos.title,
    description: videos.description,
    videoUrl: videos.videoUrl,
    thumbnailUrl: videos.thumbnailUrl,
    mimeType: videos.mimeType,
    fileSizeBytes: videos.fileSizeBytes,
    durationSeconds: videos.durationSeconds,
    visibility: videos.visibility,
    status: videos.status,
    viewsCount: videos.viewsCount,
    likesCount: sql<number>`(SELECT COUNT(*) FROM video_likes WHERE video_likes.videoId = ${videos.id} AND video_likes.value = 1)`.mapWith(Number),
    commentsCount: sql<number>`(SELECT COUNT(*) FROM comments WHERE comments.videoId = ${videos.id})`.mapWith(Number),
    hasCaptions: sql<boolean>`EXISTS(SELECT 1 FROM video_transcripts WHERE video_transcripts.videoId = ${videos.id} AND video_transcripts.hasTimestamps = 1 AND video_transcripts.vttText IS NOT NULL)`.mapWith(Boolean),
    createdAt: videos.createdAt,
    updatedAt: videos.updatedAt,
    channelHandle: channels.handle,
    channelName: channels.displayName,
    channelAvatarUrl: channels.avatarUrl,
  };
}

export async function getVideoRecordByPublicId(publicId: string): Promise<Video | null> {
  const db = await getDb();
  const rows = await db.select().from(videos).where(eq(videos.publicId, publicId)).limit(1);
  return rows[0] ?? null;
}

export async function createVideoWithClaimedUploads(input: {
  user: User;
  categoryId: number | null;
  title: string;
  description?: string | null;
  visibility: "public" | "unlisted" | "private";
  durationSeconds: number;
  videoStorageKey: string;
  thumbnailStorageKey?: string | null;
  verifiedMimeType: string;
  verifiedFileSizeBytes: number;
}): Promise<Video> {
  const db = await getDb();
  await ensureChannelForUser(input.user);

  const publicId = nanoid(11);
  const now = new Date();

  return db.transaction((tx) => {
    const videoUpload = tx
      .select()
      .from(mediaUploads)
      .where(eq(mediaUploads.storageKey, input.videoStorageKey))
      .limit(1)
      .all()[0];

    if (!videoUpload) {
      throw new Error("UPLOAD_NOT_FOUND");
    }
    if (videoUpload.userId !== input.user.id) {
      throw new Error("UPLOAD_FORBIDDEN");
    }
    if (videoUpload.bucket !== "videos" || videoUpload.kind !== "video") {
      throw new Error("UPLOAD_INVALID_BUCKET");
    }
    if (videoUpload.claimedAt !== null) {
      throw new Error("UPLOAD_ALREADY_CLAIMED");
    }

    let thumbUpload: MediaUpload | undefined;
    if (input.thumbnailStorageKey) {
      thumbUpload = tx
        .select()
        .from(mediaUploads)
        .where(eq(mediaUploads.storageKey, input.thumbnailStorageKey))
        .limit(1)
        .all()[0];

      if (!thumbUpload) {
        throw new Error("THUMB_NOT_FOUND");
      }
      if (thumbUpload.userId !== input.user.id) {
        throw new Error("THUMB_FORBIDDEN");
      }
      if (thumbUpload.bucket !== "thumbnails" || thumbUpload.kind !== "image") {
        throw new Error("THUMB_INVALID_BUCKET");
      }
      if (thumbUpload.claimedAt !== null) {
        throw new Error("THUMB_ALREADY_CLAIMED");
      }
    }

    const [created] = tx
      .insert(videos)
      .values({
        publicId,
        userId: input.user.id,
        categoryId: input.categoryId,
        title: input.title.trim(),
        description: input.description?.trim() || null,
        videoUrl: `/api/media/video/${publicId}`,
        videoStorageKey: input.videoStorageKey,
        thumbnailUrl: input.thumbnailStorageKey ? `/api/media/thumbnail/${publicId}` : null,
        thumbnailStorageKey: input.thumbnailStorageKey ?? null,
        mimeType: input.verifiedMimeType,
        fileSizeBytes: input.verifiedFileSizeBytes,
        durationSeconds: Math.max(0, Math.floor(input.durationSeconds)),
        visibility: input.visibility,
        status: "ready",
        viewsCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .all();

    if (!created) throw new Error("Failed to create video record.");

    tx.update(mediaUploads)
      .set({ claimedAt: now, claimedByEntity: `video:${publicId}` })
      .where(eq(mediaUploads.id, videoUpload.id))
      .run();

    if (thumbUpload) {
      tx.update(mediaUploads)
        .set({ claimedAt: now, claimedByEntity: `video:${publicId}` })
        .where(eq(mediaUploads.id, thumbUpload.id))
        .run();
    }

    return created;
  });
}

export async function getVideoDetailsByPublicId(publicId: string): Promise<VideoWithChannel | null> {
  const db = await getDb();
  const rows = await db
    .select(videoWithChannelSelection())
    .from(videos)
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .leftJoin(categories, eq(videos.categoryId, categories.id))
    .where(eq(videos.publicId, publicId))
    .limit(1);

  return rows[0] ?? null;
}

export function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

export async function listPublicVideos(options: {
  categorySlug?: string;
  search?: string;
  sort?: "recent" | "trending" | "views";
  channelUserId?: number;
  excludePublicId?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<VideoWithChannel[]> {
  const db = await getDb();
  const conditions = [eq(videos.visibility, "public"), eq(videos.status, "ready")];

  if (options.categorySlug && options.categorySlug !== "all") {
    conditions.push(eq(categories.slug, options.categorySlug));
  }
  if (options.channelUserId !== undefined) {
    conditions.push(eq(videos.userId, options.channelUserId));
  }
  if (options.excludePublicId) {
    conditions.push(sql`${videos.publicId} != ${options.excludePublicId}`);
  }
  if (options.search && options.search.trim().length > 0) {
    const pattern = `%${escapeSqlLikePattern(options.search.trim())}%`;
    conditions.push(
      sql`(${videos.title} LIKE ${pattern} ESCAPE '\\' OR ${videos.description} LIKE ${pattern} ESCAPE '\\' OR ${channels.displayName} LIKE ${pattern} ESCAPE '\\' OR ${channels.handle} LIKE ${pattern} ESCAPE '\\')`
    );
  }

  const orderBy =
    options.sort === "trending" || options.sort === "views"
      ? [desc(videos.viewsCount), desc(videos.createdAt)]
      : [desc(videos.createdAt)];

  const limit = Math.min(50, Math.max(1, options.limit ?? 24));
  const offset = Math.max(0, options.offset ?? 0);

  return db
    .select(videoWithChannelSelection())
    .from(videos)
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .leftJoin(categories, eq(videos.categoryId, categories.id))
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(limit)
    .offset(offset);
}

export async function listUserVideos(userId: number): Promise<VideoWithChannel[]> {
  const db = await getDb();
  return db
    .select(videoWithChannelSelection())
    .from(videos)
    .innerJoin(channels, eq(videos.userId, channels.userId))
    .leftJoin(categories, eq(videos.categoryId, categories.id))
    .where(eq(videos.userId, userId))
    .orderBy(desc(videos.createdAt));
}

export async function updateVideoWithClaimedThumbnail(
  publicId: string,
  actorUserId: number,
  isAdmin: boolean,
  input: {
    title?: string;
    description?: string | null;
    categoryId?: number | null;
    visibility?: "public" | "unlisted" | "private";
    thumbnailStorageKey?: string | null;
  }
): Promise<{ updated: Video | null; replacedThumbnailKey: string | null }> {
  const db = await getDb();
  const now = new Date();

  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(videos)
      .where(eq(videos.publicId, publicId))
      .limit(1)
      .all()[0];

    if (!existing) {
      throw new Error("VIDEO_NOT_FOUND");
    }
    if (existing.userId !== actorUserId && !isAdmin) {
      throw new Error("VIDEO_FORBIDDEN");
    }
    if (existing.status === "blocked") {
      throw new Error("VIDEO_BLOCKED");
    }

    const updates: Partial<typeof videos.$inferInsert> = {
      updatedAt: now,
    };
    let replacedThumbnailKey: string | null = null;

    if (input.title !== undefined) updates.title = input.title.trim();
    if (input.description !== undefined) updates.description = input.description?.trim() || null;
    if (input.categoryId !== undefined) updates.categoryId = input.categoryId;
    if (input.visibility !== undefined) updates.visibility = input.visibility;

    if (input.thumbnailStorageKey !== undefined && input.thumbnailStorageKey !== existing.thumbnailStorageKey) {
      if (input.thumbnailStorageKey) {
        const thumbUpload = tx
          .select()
          .from(mediaUploads)
          .where(eq(mediaUploads.storageKey, input.thumbnailStorageKey))
          .limit(1)
          .all()[0];

        if (!thumbUpload) throw new Error("THUMB_NOT_FOUND");
        if (thumbUpload.userId !== actorUserId && !isAdmin) throw new Error("THUMB_FORBIDDEN");
        if (thumbUpload.bucket !== "thumbnails" || thumbUpload.kind !== "image") {
          throw new Error("THUMB_INVALID_BUCKET");
        }
        if (thumbUpload.claimedAt !== null) throw new Error("THUMB_ALREADY_CLAIMED");

        tx.update(mediaUploads)
          .set({ claimedAt: now, claimedByEntity: `video:${publicId}` })
          .where(eq(mediaUploads.id, thumbUpload.id))
          .run();
      }

      if (existing.thumbnailStorageKey) {
        const otherRefs = tx
          .select({ id: videos.id })
          .from(videos)
          .where(
            and(
              eq(videos.thumbnailStorageKey, existing.thumbnailStorageKey),
              ne(videos.publicId, publicId)
            )
          )
          .limit(1)
          .all();
        if (otherRefs.length === 0) {
          tx.delete(mediaUploads)
            .where(eq(mediaUploads.storageKey, existing.thumbnailStorageKey))
            .run();
          replacedThumbnailKey = existing.thumbnailStorageKey;
        }
      }

      updates.thumbnailStorageKey = input.thumbnailStorageKey;
      updates.thumbnailUrl = input.thumbnailStorageKey ? `/api/media/thumbnail/${publicId}` : null;
    }

    const [updated] = tx
      .update(videos)
      .set(updates)
      .where(eq(videos.publicId, publicId))
      .returning()
      .all();

    return { updated: updated ?? null, replacedThumbnailKey };
  });
}

export async function deleteVideoAndCollectMedia(
  publicId: string,
  actorUserId: number,
  isAdmin: boolean
): Promise<{ deleted: Video | null; keysToDelete: string[] }> {
  const db = await getDb();

  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(videos)
      .where(eq(videos.publicId, publicId))
      .limit(1)
      .all()[0];

    if (!existing) {
      throw new Error("VIDEO_NOT_FOUND");
    }
    if (existing.userId !== actorUserId && !isAdmin) {
      throw new Error("VIDEO_FORBIDDEN");
    }
    if (existing.status === "blocked") {
      throw new Error("VIDEO_BLOCKED");
    }

    const [deleted] = tx
      .delete(videos)
      .where(eq(videos.publicId, publicId))
      .returning()
      .all();

    tx.run(sql`DELETE FROM video_transcript_fts WHERE videoId = ${existing.id}`);
    tx.run(sql`DELETE FROM video_transcript_segment_fts WHERE videoId = ${existing.id}`);

    const keysToDelete: string[] = [];

    if (existing.videoStorageKey) {
      const otherVideoRefs = tx
        .select({ id: videos.id })
        .from(videos)
        .where(eq(videos.videoStorageKey, existing.videoStorageKey))
        .limit(1)
        .all();
      if (otherVideoRefs.length === 0) {
        tx.delete(mediaUploads)
          .where(eq(mediaUploads.storageKey, existing.videoStorageKey))
          .run();
        keysToDelete.push(existing.videoStorageKey);
      }
    }

    if (existing.thumbnailStorageKey) {
      const otherThumbRefs = tx
        .select({ id: videos.id })
        .from(videos)
        .where(eq(videos.thumbnailStorageKey, existing.thumbnailStorageKey))
        .limit(1)
        .all();
      if (otherThumbRefs.length === 0) {
        tx.delete(mediaUploads)
          .where(eq(mediaUploads.storageKey, existing.thumbnailStorageKey))
          .run();
        keysToDelete.push(existing.thumbnailStorageKey);
      }
    }

    return { deleted: deleted ?? null, keysToDelete };
  });
}

export function toUtcDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export async function incrementVideoViews(
  publicId: string,
  now: Date = new Date()
): Promise<number> {
  const db = await getDb();
  const dayKey = toUtcDayKey(now);

  return db.transaction((tx) => {
    const updated = tx
      .update(videos)
      .set({ viewsCount: sql`${videos.viewsCount} + 1` })
      .where(eq(videos.publicId, publicId))
      .returning({ id: videos.id, viewsCount: videos.viewsCount })
      .all()[0];

    if (!updated) {
      return 0;
    }

    tx.insert(videoDailyMetrics)
      .values({
        videoId: updated.id,
        dayKey,
        viewsCount: 1,
        watchSeconds: 0,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [videoDailyMetrics.videoId, videoDailyMetrics.dayKey],
        set: {
          viewsCount: sql`${videoDailyMetrics.viewsCount} + 1`,
          updatedAt: now,
        },
      })
      .run();

    return updated.viewsCount;
  });
}
