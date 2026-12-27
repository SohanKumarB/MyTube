import { and, asc, desc, eq, isNull, lte, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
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
import {
  hashPassword,
  needsPasswordRehashForWorker,
  normalizeHandle,
  verifyPassword,
} from "./_core/localAuth";
import {
  getUniqueConstraintField,
  isSqliteUniqueError,
  resolveDbHandle,
  type AppDbHandle,
  type AppDrizzleDb,
} from "./dbAdapter";
import { resolveMediaStorage } from "./mediaAdapter";
import { isAllowedMediaMime } from "./mediaValidation";

export const DEFAULT_CATEGORIES = [
  { slug: "education", name: "Education", description: "Courses, tutorials, and deep dives" },
  { slug: "technology", name: "Technology", description: "Software, hardware, and engineering" },
  { slug: "science", name: "Science", description: "Physics, biology, math, and space" },
  { slug: "design", name: "Design", description: "UI/UX, architecture, and creative craft" },
  { slug: "music", name: "Music", description: "Performances, theory, and production" },
  { slug: "gaming", name: "Gaming", description: "Gameplay, commentary, and devlogs" },
  { slug: "productivity", name: "Productivity", description: "Workflows, study systems, and focus" },
  { slug: "podcasts", name: "Podcasts", description: "Long-form conversations and interviews" },
] as const;

type MediaDeleteHandler = (storageKey: string) => Promise<void> | void;

let defaultMediaDeleteHandler: MediaDeleteHandler | null = null;

export function registerDefaultMediaDeleteHandler(handler: MediaDeleteHandler): void {
  defaultMediaDeleteHandler = handler;
}

async function deleteMediaAssetSafely(
  storageKey: string,
  handler?: MediaDeleteHandler
): Promise<void> {
  const fn = handler ?? defaultMediaDeleteHandler;
  if (fn) {
    await fn(storageKey);
    return;
  }
  try {
    await resolveMediaStorage().delete(storageKey);
  } catch {
    // Ignore when no media adapter is initialized in pure unit test contexts
  }
}

export async function seedDefaultCategories(dbHandle?: AppDbHandle): Promise<void> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const existingCategories = await db.select({ id: categories.id }).from(categories).limit(1);
  if (existingCategories.length === 0) {
    await db
      .insert(categories)
      .values(DEFAULT_CATEGORIES.map((category) => ({ ...category })))
      .onConflictDoNothing();
  }
}

export async function upsertUser(user: InsertUser, dbHandle?: AppDbHandle): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const { drizzle: db } = await resolveDbHandle(dbHandle);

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

export async function getUserByOpenId(openId: string, dbHandle?: AppDbHandle) {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function listCategories(dbHandle?: AppDbHandle) {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  return db.select().from(categories).orderBy(asc(categories.id));
}

export async function getCategoryById(id: number, dbHandle?: AppDbHandle) {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const rows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  return rows[0] ?? null;
}

// ============================================================================
// Local Authentication & User Credentials
// ============================================================================

async function generateUniqueHandle(
  db: Pick<AppDrizzleDb, "select">,
  seed: string
): Promise<string> {
  const base = normalizeHandle(seed) || `creator-${nanoid(6).toLowerCase()}`;
  const candidateBase = base.length >= 3 ? base : `${base}-${nanoid(4).toLowerCase()}`;
  let candidate = candidateBase;

  for (let attempt = 0; attempt < 10; attempt++) {
    const existing = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.handle, candidate))
      .limit(1);
    if (existing.length === 0) return candidate;
    candidate = `${candidateBase.slice(0, 22)}-${nanoid(5).toLowerCase()}`;
  }
  return `creator-${nanoid(8).toLowerCase()}`;
}

export async function registerLocalUser(
  input: {
    name: string;
    email: string;
    password: string;
    handle?: string;
  },
  dbHandle?: AppDbHandle
): Promise<{ user: User; channel: Channel }> {
  const { drizzle: db, raw } = await resolveDbHandle(dbHandle);
  const normalizedEmail = input.email.trim().toLowerCase();
  const displayName = input.name.trim();

  if (input.handle && input.handle.trim().length > 0) {
    if (normalizeHandle(input.handle).length < 3) {
      throw new Error("INVALID_HANDLE");
    }
  }

  const existingEmail = await db
    .select({ id: userCredentials.id })
    .from(userCredentials)
    .where(eq(userCredentials.email, normalizedEmail))
    .limit(1);

  if (existingEmail.length > 0) {
    throw new Error("EMAIL_TAKEN");
  }

  let chosenHandle: string;
  if (input.handle && input.handle.trim().length > 0) {
    chosenHandle = normalizeHandle(input.handle);
    const existingHandle = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.handle, chosenHandle))
      .limit(1);
    if (existingHandle.length > 0) {
      throw new Error("HANDLE_TAKEN");
    }
  } else {
    chosenHandle = await generateUniqueHandle(db, displayName || normalizedEmail.split("@")[0]!);
  }

  const passwordHash = await hashPassword(input.password);
  const openId = `local_${nanoid(16)}`;
  const now = new Date();
  const nowMs = now.getTime();

  const [createdUser] = await db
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
    .returning();

  if (!createdUser) {
    throw new Error("Failed to create user record.");
  }

  try {
    await raw.batch([
      {
        sql: `INSERT INTO user_credentials (userId, email, passwordHash, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`,
        params: [createdUser.id, normalizedEmail, passwordHash, nowMs, nowMs],
      },
      {
        sql: `INSERT INTO channels (userId, handle, displayName, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)`,
        params: [createdUser.id, chosenHandle, displayName, nowMs, nowMs],
      },
    ]);
  } catch (error) {
    await db.delete(users).where(eq(users.id, createdUser.id)).catch(() => {});
    if (isSqliteUniqueError(error)) {
      const msg = getUniqueConstraintField(error);
      if (msg.includes("channels.handle")) throw new Error("HANDLE_TAKEN");
      if (msg.includes("user_credentials.email")) throw new Error("EMAIL_TAKEN");
    }
    throw error;
  }

  const [createdChannel] = await db
    .select()
    .from(channels)
    .where(eq(channels.userId, createdUser.id))
    .limit(1);

  if (!createdChannel) {
    await db.delete(users).where(eq(users.id, createdUser.id)).catch(() => {});
    throw new Error("Failed to create channel record.");
  }

  return { user: createdUser, channel: createdChannel };
}

let dummyPbkdf2HashPromise: Promise<string> | null = null;

async function verifyDummyPasswordTiming(): Promise<void> {
  if (!dummyPbkdf2HashPromise) {
    dummyPbkdf2HashPromise = hashPassword("mytube-timing-equalizer-secret", {
      algorithm: "pbkdf2",
    });
  }
  const dummyHash = await dummyPbkdf2HashPromise;
  await verifyPassword("mytube-wrong-password-probe", dummyHash).catch(() => false);
}

export async function authenticateLocalUser(
  input: {
    email: string;
    password: string;
  },
  dbHandle?: AppDbHandle,
  options?: { upgradeLegacyScrypt?: boolean }
): Promise<{ user: User; channel: Channel | null } | null> {
  const handle = await resolveDbHandle(dbHandle);
  const db = handle.drizzle;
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
  if (!match) {
    await verifyDummyPasswordTiming();
    return null;
  }

  const isMatch = await verifyPassword(input.password, match.cred.passwordHash);
  if (!isMatch) {
    return null;
  }

  const now = new Date();
  if (
    (options?.upgradeLegacyScrypt ?? false) ||
    needsPasswordRehashForWorker(match.cred.passwordHash)
  ) {
    if (match.cred.passwordHash.startsWith("scrypt:")) {
      try {
        const upgradedHash = await hashPassword(input.password, { algorithm: "pbkdf2" });
        await db
          .update(userCredentials)
          .set({ passwordHash: upgradedHash, updatedAt: now })
          .where(eq(userCredentials.id, match.cred.id));
      } catch {
        // Transparent upgrade failure should not block a valid sign-in.
      }
    }
  }
  await db
    .update(users)
    .set({ lastSignedIn: now, updatedAt: now })
    .where(eq(users.id, match.user.id));

  const channel = await getChannelByUserId(match.user.id, handle);
  return { user: { ...match.user, lastSignedIn: now }, channel };
}

// ============================================================================
// Media Upload Ownership & Orphan Tracking
// ============================================================================

export async function recordPendingUpload(
  input: {
    storageKey: string;
    userId: number;
    kind: "video" | "image";
    bucket: "videos" | "thumbnails" | "avatars" | "banners";
    mimeType: string;
    fileSizeBytes: number;
  },
  dbHandle?: AppDbHandle
): Promise<MediaUpload> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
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

export async function getMediaUploadByKey(
  storageKey: string,
  dbHandle?: AppDbHandle
): Promise<MediaUpload | null> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const rows = await db
    .select()
    .from(mediaUploads)
    .where(eq(mediaUploads.storageKey, storageKey))
    .limit(1);
  return rows[0] ?? null;
}

export async function finalizePendingUpload(
  input: {
    storageKey: string;
    userId: number;
    mimeType: string;
    fileSizeBytes: number;
  },
  dbHandle?: AppDbHandle
): Promise<MediaUpload | null> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const [updated] = await db
    .update(mediaUploads)
    .set({
      mimeType: input.mimeType,
      fileSizeBytes: input.fileSizeBytes,
    })
    .where(
      and(
        eq(mediaUploads.storageKey, input.storageKey),
        eq(mediaUploads.userId, input.userId),
        isNull(mediaUploads.claimedAt)
      )
    )
    .returning();
  return updated ?? null;
}

export async function deletePendingUploadRecord(
  storageKey: string,
  userId: number,
  dbHandle?: AppDbHandle
): Promise<void> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  await db
    .delete(mediaUploads)
    .where(
      and(
        eq(mediaUploads.storageKey, storageKey),
        eq(mediaUploads.userId, userId),
        isNull(mediaUploads.claimedAt)
      )
    );
}

export const DEFAULT_ABANDONED_UPLOAD_PRUNE_LIMIT = 50;

export async function pruneAbandonedMediaUploads(
  maxAgeMs: number = 24 * 60 * 60 * 1000,
  options?: {
    dbHandle?: AppDbHandle;
    onDeleteMediaFile?: MediaDeleteHandler;
    limit?: number;
  }
): Promise<number> {
  const { drizzle: db } = await resolveDbHandle(options?.dbHandle);
  const cutoff = new Date(Date.now() - maxAgeMs);
  const batchLimit = Math.min(
    200,
    Math.max(1, Math.floor(options?.limit ?? DEFAULT_ABANDONED_UPLOAD_PRUNE_LIMIT))
  );

  const stale = await db
    .select({ id: mediaUploads.id, storageKey: mediaUploads.storageKey })
    .from(mediaUploads)
    .where(and(isNull(mediaUploads.claimedAt), lte(mediaUploads.createdAt, cutoff)))
    .orderBy(asc(mediaUploads.createdAt), asc(mediaUploads.id))
    .limit(batchLimit);

  if (stale.length === 0) return 0;

  let prunedCount = 0;
  for (const row of stale) {
    // Re-check claimedAt IS NULL and cutoff atomically so a concurrently claimed upload is never deleted.
    const deletedRows = await db
      .delete(mediaUploads)
      .where(
        and(
          eq(mediaUploads.id, row.id),
          isNull(mediaUploads.claimedAt),
          lte(mediaUploads.createdAt, cutoff)
        )
      )
      .returning({ id: mediaUploads.id, storageKey: mediaUploads.storageKey });

    if (deletedRows.length === 1) {
      await deleteMediaAssetSafely(deletedRows[0]!.storageKey, options?.onDeleteMediaFile);
      prunedCount += 1;
    }
  }
  return prunedCount;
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

export async function getChannelByUserId(
  userId: number,
  dbHandle?: AppDbHandle
): Promise<Channel | null> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const rows = await db.select().from(channels).where(eq(channels.userId, userId)).limit(1);
  return rows[0] ?? null;
}

export async function getChannelByHandle(
  handle: string,
  dbHandle?: AppDbHandle
): Promise<Channel | null> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const normalized = normalizeHandle(handle);
  if (!normalized) return null;
  const rows = await db.select().from(channels).where(eq(channels.handle, normalized)).limit(1);
  return rows[0] ?? null;
}

export async function createChannelForUser(
  userId: number,
  input: { handle: string; displayName: string; bio?: string | null },
  dbHandle?: AppDbHandle
): Promise<Channel> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const normalized = normalizeHandle(input.handle);
  if (normalized.length < 3) {
    throw new Error("INVALID_HANDLE");
  }

  const existing = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.userId, userId))
    .limit(1);
  if (existing.length > 0) {
    throw new Error("CHANNEL_EXISTS");
  }

  const handleTaken = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.handle, normalized))
    .limit(1);
  if (handleTaken.length > 0) {
    throw new Error("HANDLE_TAKEN");
  }

  const now = new Date();
  try {
    const [created] = await db
      .insert(channels)
      .values({
        userId,
        handle: normalized,
        displayName: input.displayName.trim(),
        bio: input.bio?.trim() || null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!created) throw new Error("Failed to create channel.");
    return created;
  } catch (error) {
    if (isSqliteUniqueError(error)) {
      const msg = getUniqueConstraintField(error);
      if (msg.includes("channels.userid")) throw new Error("CHANNEL_EXISTS");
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
  },
  options?: { dbHandle?: AppDbHandle; onDeleteMediaFile?: MediaDeleteHandler }
): Promise<Channel> {
  const { drizzle: db, raw } = await resolveDbHandle(options?.dbHandle);

  const currentRows = await db
    .select()
    .from(channels)
    .where(eq(channels.userId, userId))
    .limit(1);
  const current = currentRows[0];
  if (!current) {
    throw new Error("CHANNEL_NOT_FOUND");
  }

  const now = new Date();
  const nowMs = now.getTime();
  const setClauses: string[] = ["updatedAt = ?"];
  const setParams: unknown[] = [nowMs];
  const batchStatements: Array<{ sql: string; params?: unknown[] }> = [];
  const keysToClean: string[] = [];

  if (input.handle !== undefined) {
    const normalized = normalizeHandle(input.handle);
    if (normalized.length < 3) {
      throw new Error("INVALID_HANDLE");
    }
    if (normalized !== current.handle) {
      const taken = await db
        .select({ id: channels.id })
        .from(channels)
        .where(eq(channels.handle, normalized))
        .limit(1);
      if (taken.length > 0) {
        throw new Error("HANDLE_TAKEN");
      }
    }
    setClauses.push("handle = ?");
    setParams.push(normalized);
  }

  if (input.displayName !== undefined) {
    setClauses.push("displayName = ?");
    setParams.push(input.displayName.trim());
  }
  if (input.bio !== undefined) {
    setClauses.push("bio = ?");
    setParams.push(input.bio ? input.bio.trim() : null);
  }

  const prepareChannelAsset = async (
    nextUrl: string | null | undefined,
    currentUrl: string | null,
    expectedBucket: "avatars" | "banners",
    columnName: "avatarUrl" | "bannerUrl"
  ): Promise<void> => {
    if (nextUrl === undefined) return;
    const normalizedNext = nextUrl ? nextUrl.trim() : null;
    if (normalizedNext === currentUrl) return;

    if (normalizedNext) {
      const nextKey = extractAssetStorageKey(normalizedNext);
      if (!nextKey || !nextKey.startsWith(`${expectedBucket}/`)) {
        throw new Error("INVALID_ASSET");
      }
      const uploadRow = (
        await db
          .select()
          .from(mediaUploads)
          .where(eq(mediaUploads.storageKey, nextKey))
          .limit(1)
      )[0];

      if (!uploadRow || uploadRow.userId !== userId || uploadRow.bucket !== expectedBucket) {
        throw new Error("ASSET_FORBIDDEN");
      }
      if (uploadRow.fileSizeBytes <= 0 || !isAllowedMediaMime(uploadRow.mimeType)) {
        throw new Error("ASSET_NOT_READY");
      }
      if (
        uploadRow.claimedAt !== null &&
        uploadRow.claimedByEntity !== `channel:${current.id}`
      ) {
        throw new Error("ASSET_ALREADY_CLAIMED");
      }
      if (uploadRow.claimedAt === null) {
        batchStatements.push({
          sql: `UPDATE media_uploads SET claimedAt = ?, claimedByEntity = ? WHERE id = ? AND fileSizeBytes > 0 AND (claimedAt IS NULL OR claimedByEntity = ?)`,
          params: [nowMs, `channel:${current.id}`, uploadRow.id, `channel:${current.id}`],
        });
      }
    }

    const oldKey = extractAssetStorageKey(currentUrl);
    if (oldKey) {
      batchStatements.push({
        sql: `DELETE FROM media_uploads WHERE storageKey = ?`,
        params: [oldKey],
      });
      keysToClean.push(oldKey);
    }

    setClauses.push(`${columnName} = ?`);
    setParams.push(normalizedNext);
  };

  await prepareChannelAsset(input.avatarUrl, current.avatarUrl, "avatars", "avatarUrl");
  await prepareChannelAsset(input.bannerUrl, current.bannerUrl, "banners", "bannerUrl");

  batchStatements.push({
    sql: `UPDATE channels SET ${setClauses.join(", ")} WHERE id = ?`,
    params: [...setParams, current.id],
  });

  try {
    await raw.batch(batchStatements);
  } catch (error) {
    if (isSqliteUniqueError(error)) {
      const msg = getUniqueConstraintField(error);
      if (msg.includes("channels.handle")) throw new Error("HANDLE_TAKEN");
    }
    throw error;
  }

  for (const oldKey of keysToClean) {
    await deleteMediaAssetSafely(oldKey, options?.onDeleteMediaFile);
  }

  const [updated] = await db
    .select()
    .from(channels)
    .where(eq(channels.id, current.id))
    .limit(1);

  if (!updated) throw new Error("Failed to update channel.");
  return updated;
}

export async function ensureChannelForUser(
  user: User,
  dbHandle?: AppDbHandle
): Promise<Channel> {
  const handleRef = await resolveDbHandle(dbHandle);
  const existing = await getChannelByUserId(user.id, handleRef);
  if (existing) return existing;
  const seed = user.name || user.email?.split("@")[0] || `creator-${user.id}`;
  const handle = await generateUniqueHandle(handleRef.drizzle, seed);
  try {
    return await createChannelForUser(
      user.id,
      {
        handle,
        displayName: user.name?.trim() || "MyTube Creator",
      },
      handleRef
    );
  } catch (error) {
    if (error instanceof Error && error.message === "CHANNEL_EXISTS") {
      const reloaded = await getChannelByUserId(user.id, handleRef);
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

export async function getVideoRecordByPublicId(
  publicId: string,
  dbHandle?: AppDbHandle
): Promise<Video | null> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const rows = await db.select().from(videos).where(eq(videos.publicId, publicId)).limit(1);
  return rows[0] ?? null;
}

export async function createVideoWithClaimedUploads(
  input: {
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
  },
  dbHandle?: AppDbHandle
): Promise<Video> {
  const handleRef = await resolveDbHandle(dbHandle);
  const db = handleRef.drizzle;
  await ensureChannelForUser(input.user, handleRef);

  const publicId = nanoid(11);
  const now = new Date();

  const videoUpload = (
    await db
      .select()
      .from(mediaUploads)
      .where(eq(mediaUploads.storageKey, input.videoStorageKey))
      .limit(1)
  )[0];

  if (!videoUpload) {
    throw new Error("UPLOAD_NOT_FOUND");
  }
  if (videoUpload.userId !== input.user.id) {
    throw new Error("UPLOAD_FORBIDDEN");
  }
  if (videoUpload.bucket !== "videos" || videoUpload.kind !== "video") {
    throw new Error("UPLOAD_INVALID_BUCKET");
  }
  if (videoUpload.fileSizeBytes <= 0) {
    throw new Error("UPLOAD_NOT_FOUND");
  }
  if (videoUpload.claimedAt !== null) {
    throw new Error("UPLOAD_ALREADY_CLAIMED");
  }

  let thumbUpload: MediaUpload | undefined;
  if (input.thumbnailStorageKey) {
    thumbUpload = (
      await db
        .select()
        .from(mediaUploads)
        .where(eq(mediaUploads.storageKey, input.thumbnailStorageKey))
        .limit(1)
    )[0];

    if (!thumbUpload) {
      throw new Error("THUMB_NOT_FOUND");
    }
    if (thumbUpload.userId !== input.user.id) {
      throw new Error("THUMB_FORBIDDEN");
    }
    if (thumbUpload.bucket !== "thumbnails" || thumbUpload.kind !== "image") {
      throw new Error("THUMB_INVALID_BUCKET");
    }
    if (thumbUpload.fileSizeBytes <= 0) {
      throw new Error("THUMB_NOT_FOUND");
    }
    if (thumbUpload.claimedAt !== null) {
      throw new Error("THUMB_ALREADY_CLAIMED");
    }
  }

  const claimedVideo = await db
    .update(mediaUploads)
    .set({ claimedAt: now, claimedByEntity: `video:${publicId}` })
    .where(and(eq(mediaUploads.id, videoUpload.id), isNull(mediaUploads.claimedAt)))
    .returning({ id: mediaUploads.id });

  if (claimedVideo.length !== 1) {
    throw new Error("UPLOAD_ALREADY_CLAIMED");
  }

  let claimedThumbId: number | null = null;
  try {
    if (thumbUpload) {
      const claimedThumb = await db
        .update(mediaUploads)
        .set({ claimedAt: now, claimedByEntity: `video:${publicId}` })
        .where(and(eq(mediaUploads.id, thumbUpload.id), isNull(mediaUploads.claimedAt)))
        .returning({ id: mediaUploads.id });

      if (claimedThumb.length !== 1) {
        throw new Error("THUMB_ALREADY_CLAIMED");
      }
      claimedThumbId = thumbUpload.id;
    }

    const [created] = await db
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
      .returning();

    if (!created) throw new Error("Failed to create video record.");
    return created;
  } catch (error) {
    await db
      .update(mediaUploads)
      .set({ claimedAt: null, claimedByEntity: null })
      .where(
        and(
          eq(mediaUploads.id, videoUpload.id),
          eq(mediaUploads.claimedByEntity, `video:${publicId}`)
        )
      )
      .catch(() => {});
    if (claimedThumbId !== null) {
      await db
        .update(mediaUploads)
        .set({ claimedAt: null, claimedByEntity: null })
        .where(
          and(
            eq(mediaUploads.id, claimedThumbId),
            eq(mediaUploads.claimedByEntity, `video:${publicId}`)
          )
        )
        .catch(() => {});
    }
    throw error;
  }
}

export async function getVideoDetailsByPublicId(
  publicId: string,
  dbHandle?: AppDbHandle
): Promise<VideoWithChannel | null> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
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

export async function listPublicVideos(
  options: {
    categorySlug?: string;
    search?: string;
    sort?: "recent" | "trending" | "views";
    channelUserId?: number;
    excludePublicId?: string;
    limit?: number;
    offset?: number;
  } = {},
  dbHandle?: AppDbHandle
): Promise<VideoWithChannel[]> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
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

export async function listUserVideos(
  userId: number,
  dbHandle?: AppDbHandle
): Promise<VideoWithChannel[]> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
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
  },
  dbHandle?: AppDbHandle
): Promise<{ updated: Video | null; replacedThumbnailKey: string | null }> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const now = new Date();

  const existing = (
    await db.select().from(videos).where(eq(videos.publicId, publicId)).limit(1)
  )[0];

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
  let claimedThumbId: number | null = null;

  if (input.title !== undefined) updates.title = input.title.trim();
  if (input.description !== undefined) updates.description = input.description?.trim() || null;
  if (input.categoryId !== undefined) updates.categoryId = input.categoryId;
  if (input.visibility !== undefined) updates.visibility = input.visibility;

  if (
    input.thumbnailStorageKey !== undefined &&
    input.thumbnailStorageKey !== existing.thumbnailStorageKey
  ) {
    if (input.thumbnailStorageKey) {
      const thumbUpload = (
        await db
          .select()
          .from(mediaUploads)
          .where(eq(mediaUploads.storageKey, input.thumbnailStorageKey))
          .limit(1)
      )[0];

      if (!thumbUpload) throw new Error("THUMB_NOT_FOUND");
      if (thumbUpload.userId !== actorUserId && !isAdmin) throw new Error("THUMB_FORBIDDEN");
      if (thumbUpload.bucket !== "thumbnails" || thumbUpload.kind !== "image") {
        throw new Error("THUMB_INVALID_BUCKET");
      }
      if (thumbUpload.fileSizeBytes <= 0) throw new Error("THUMB_NOT_FOUND");
      if (thumbUpload.claimedAt !== null) throw new Error("THUMB_ALREADY_CLAIMED");

      const claimed = await db
        .update(mediaUploads)
        .set({ claimedAt: now, claimedByEntity: `video:${publicId}` })
        .where(and(eq(mediaUploads.id, thumbUpload.id), isNull(mediaUploads.claimedAt)))
        .returning({ id: mediaUploads.id });

      if (claimed.length !== 1) throw new Error("THUMB_ALREADY_CLAIMED");
      claimedThumbId = thumbUpload.id;
    }

    updates.thumbnailStorageKey = input.thumbnailStorageKey;
    updates.thumbnailUrl = input.thumbnailStorageKey
      ? `/api/media/thumbnail/${publicId}`
      : null;
  }

  try {
    const [updated] = await db
      .update(videos)
      .set(updates)
      .where(and(eq(videos.publicId, publicId), ne(videos.status, "blocked")))
      .returning();

    if (!updated) {
      throw new Error("VIDEO_BLOCKED");
    }

    if (
      input.thumbnailStorageKey !== undefined &&
      input.thumbnailStorageKey !== existing.thumbnailStorageKey &&
      existing.thumbnailStorageKey
    ) {
      const otherRefs = await db
        .select({ id: videos.id })
        .from(videos)
        .where(
          and(
            eq(videos.thumbnailStorageKey, existing.thumbnailStorageKey),
            ne(videos.publicId, publicId)
          )
        )
        .limit(1);
      if (otherRefs.length === 0) {
        await db
          .delete(mediaUploads)
          .where(eq(mediaUploads.storageKey, existing.thumbnailStorageKey));
        replacedThumbnailKey = existing.thumbnailStorageKey;
      }
    }

    return { updated, replacedThumbnailKey };
  } catch (error) {
    if (claimedThumbId !== null) {
      await db
        .update(mediaUploads)
        .set({ claimedAt: null, claimedByEntity: null })
        .where(
          and(
            eq(mediaUploads.id, claimedThumbId),
            eq(mediaUploads.claimedByEntity, `video:${publicId}`)
          )
        )
        .catch(() => {});
    }
    throw error;
  }
}

export async function deleteVideoAndCollectMedia(
  publicId: string,
  actorUserId: number,
  isAdmin: boolean,
  dbHandle?: AppDbHandle
): Promise<{ deleted: Video | null; keysToDelete: string[] }> {
  const { drizzle: db, raw } = await resolveDbHandle(dbHandle);

  const existing = (
    await db.select().from(videos).where(eq(videos.publicId, publicId)).limit(1)
  )[0];

  if (!existing) {
    throw new Error("VIDEO_NOT_FOUND");
  }
  if (existing.userId !== actorUserId && !isAdmin) {
    throw new Error("VIDEO_FORBIDDEN");
  }
  if (existing.status === "blocked") {
    throw new Error("VIDEO_BLOCKED");
  }

  const batchResults = await raw.batch([
    {
      sql: `DELETE FROM videos WHERE id = ? AND status != 'blocked'`,
      params: [existing.id],
    },
    {
      sql: `DELETE FROM video_transcript_fts
            WHERE videoId = ?
              AND NOT EXISTS (SELECT 1 FROM videos WHERE id = ?)`,
      params: [existing.id, existing.id],
    },
    {
      sql: `DELETE FROM video_transcript_segment_fts
            WHERE videoId = ?
              AND NOT EXISTS (SELECT 1 FROM videos WHERE id = ?)`,
      params: [existing.id, existing.id],
    },
  ]);

  if ((batchResults[0]?.changes ?? 0) === 0) {
    throw new Error("VIDEO_BLOCKED");
  }

  const keysToDelete: string[] = [];

  if (existing.videoStorageKey) {
    const otherVideoRefs = await db
      .select({ id: videos.id })
      .from(videos)
      .where(eq(videos.videoStorageKey, existing.videoStorageKey))
      .limit(1);
    if (otherVideoRefs.length === 0) {
      await db
        .delete(mediaUploads)
        .where(eq(mediaUploads.storageKey, existing.videoStorageKey));
      keysToDelete.push(existing.videoStorageKey);
    }
  }

  if (existing.thumbnailStorageKey) {
    const otherThumbRefs = await db
      .select({ id: videos.id })
      .from(videos)
      .where(eq(videos.thumbnailStorageKey, existing.thumbnailStorageKey))
      .limit(1);
    if (otherThumbRefs.length === 0) {
      await db
        .delete(mediaUploads)
        .where(eq(mediaUploads.storageKey, existing.thumbnailStorageKey));
      keysToDelete.push(existing.thumbnailStorageKey);
    }
  }

  return { deleted: existing, keysToDelete };
}

export function toUtcDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export async function incrementVideoViews(
  publicId: string,
  now: Date = new Date(),
  dbHandle?: AppDbHandle
): Promise<number> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const dayKey = toUtcDayKey(now);

  const [updated] = await db
    .update(videos)
    .set({ viewsCount: sql`${videos.viewsCount} + 1` })
    .where(eq(videos.publicId, publicId))
    .returning({ id: videos.id, viewsCount: videos.viewsCount });

  if (!updated) {
    return 0;
  }

  await db
    .insert(videoDailyMetrics)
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
    });

  return updated.viewsCount;
}
