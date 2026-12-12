import crypto from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, lte } from "drizzle-orm";
import { sessions, users, type User } from "../../drizzle/schema";
import { getDb } from "../db";

export const LOCAL_SESSION_PREFIX = "mts_";
export const SESSION_DURATION_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SESSION_PRUNE_INTERVAL_MS = 10 * 60 * 1000;

let lastPruneAt = 0;

function scryptAsync(
  password: string,
  salt: string,
  keylen: number,
  options: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

// Keep promisify imported cleanly if needed elsewhere
void promisify;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  try {
    const expected = Buffer.from(expectedHex, "hex");
    const actual = await scryptAsync(password, salt, expected.length, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export async function pruneExpiredSessions(now: Date = new Date()): Promise<number> {
  const db = await getDb();
  const deleted = await db
    .delete(sessions)
    .where(lte(sessions.expiresAt, now))
    .returning({ id: sessions.id });
  return deleted.length;
}

export async function createLocalSession(
  userId: number,
  expiresInMs: number = SESSION_DURATION_MS
): Promise<{ token: string; expiresAt: Date }> {
  const db = await getDb();
  const rawToken = `${LOCAL_SESSION_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
  const tokenHash = hashSessionToken(rawToken);
  const nowMs = Date.now();
  const expiresAt = new Date(nowMs + expiresInMs);

  await db.insert(sessions).values({
    tokenHash,
    userId,
    expiresAt,
  });

  if (nowMs - lastPruneAt > SESSION_PRUNE_INTERVAL_MS) {
    lastPruneAt = nowMs;
    await pruneExpiredSessions(new Date(nowMs)).catch(() => {});
  }

  return { token: rawToken, expiresAt };
}

export async function verifyLocalSession(rawToken: string): Promise<User | null> {
  if (!rawToken.startsWith(LOCAL_SESSION_PREFIX)) {
    return null;
  }
  const db = await getDb();
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);

  return rows[0]?.user ?? null;
}

export async function revokeLocalSession(rawToken: string | undefined | null): Promise<void> {
  if (!rawToken || !rawToken.startsWith(LOCAL_SESSION_PREFIX)) {
    return;
  }
  const db = await getDb();
  const tokenHash = hashSessionToken(rawToken);
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

export function normalizeHandle(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^@+/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}
