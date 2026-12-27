import { and, eq, gt, lte } from "drizzle-orm";
import { sessions, users, type User } from "../../drizzle/schema";
import { resolveDbHandle, type AppDbHandle } from "../dbAdapter";

export const LOCAL_SESSION_PREFIX = "mts_";
export const SESSION_DURATION_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 64;
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_MIN_ITERATIONS = 10_000;
const PBKDF2_MAX_ITERATIONS = 100_000;
const PBKDF2_KEY_BITS = 256;
const SESSION_PRUNE_INTERVAL_MS = 10 * 60 * 1000;

let lastPruneAt = 0;

export function isCloudflareWorkerRuntime(): boolean {
  return (
    typeof navigator !== "undefined" &&
    navigator.userAgent === "Cloudflare-Workers"
  );
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

type NodeCryptoModule = typeof import("node:crypto");

async function loadNodeCrypto(): Promise<NodeCryptoModule | null> {
  try {
    const spec = "node:" + "crypto";
    const mod = (await import(/* @vite-ignore */ spec)) as NodeCryptoModule;
    return typeof mod?.scrypt === "function" ? mod : null;
  } catch {
    return null;
  }
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
  keyBits: number
): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(password);
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    "raw",
    encoded,
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const saltCopy = new Uint8Array(salt);
  const derived = await globalThis.crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: saltCopy,
      iterations,
    },
    keyMaterial,
    keyBits
  );
  return new Uint8Array(derived);
}

async function hashPasswordPbkdf2(password: string): Promise<string> {
  const saltBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const derived = await derivePbkdf2Bits(
    password,
    saltBytes,
    PBKDF2_ITERATIONS,
    PBKDF2_KEY_BITS
  );
  return `pbkdf2_sha256:${PBKDF2_ITERATIONS}:${bytesToHex(saltBytes)}:${bytesToHex(derived)}`;
}

async function scryptAsync(
  nodeCrypto: NodeCryptoModule,
  password: string,
  salt: string,
  keylen: number
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    nodeCrypto.scrypt(
      password,
      salt,
      keylen,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(new Uint8Array(derivedKey));
      }
    );
  });
}

export async function hashPassword(
  password: string,
  options?: { algorithm?: "pbkdf2" | "scrypt" }
): Promise<string> {
  const usePbkdf2 =
    options?.algorithm === "pbkdf2" ||
    (options?.algorithm !== "scrypt" && isCloudflareWorkerRuntime());

  if (usePbkdf2) {
    return hashPasswordPbkdf2(password);
  }

  const nodeCrypto = await loadNodeCrypto();
  if (!nodeCrypto) {
    return hashPasswordPbkdf2(password);
  }

  const salt = bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  const derived = await scryptAsync(nodeCrypto, password, salt, SCRYPT_KEY_LEN);
  return `scrypt:${salt}:${bytesToHex(derived)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (storedHash.startsWith("pbkdf2_sha256:")) {
    const parts = storedHash.split(":");
    if (parts.length !== 4) return false;
    const [, iterRaw, saltHex, expectedHex] = parts;
    const iterations = Number.parseInt(iterRaw ?? "", 10);
    if (
      !Number.isFinite(iterations) ||
      iterations < PBKDF2_MIN_ITERATIONS ||
      iterations > PBKDF2_MAX_ITERATIONS
    ) {
      return false;
    }
    const saltBytes = hexToBytes(saltHex ?? "");
    const expectedBytes = hexToBytes(expectedHex ?? "");
    if (!saltBytes || !expectedBytes || expectedBytes.length === 0) {
      return false;
    }
    try {
      const actual = await derivePbkdf2Bits(
        password,
        saltBytes,
        iterations,
        expectedBytes.length * 8
      );
      return constantTimeEqual(expectedBytes, actual);
    } catch {
      return false;
    }
  }

  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const expected = hexToBytes(expectedHex);
  if (!expected) return false;

  const nodeCrypto = await loadNodeCrypto();
  if (!nodeCrypto) {
    return false;
  }

  try {
    const actual = await scryptAsync(nodeCrypto, password, salt, expected.length);
    return constantTimeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function needsPasswordRehashForWorker(storedHash: string): boolean {
  return isCloudflareWorkerRuntime() && storedHash.startsWith("scrypt:");
}

export async function hashSessionToken(rawToken: string): Promise<string> {
  const bytes = new TextEncoder().encode(rawToken);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

export async function pruneExpiredSessions(
  now: Date = new Date(),
  dbHandle?: AppDbHandle
): Promise<number> {
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const deleted = await db
    .delete(sessions)
    .where(lte(sessions.expiresAt, now))
    .returning({ id: sessions.id });
  return deleted.length;
}

export async function createLocalSession(
  userId: number,
  expiresInMs: number = SESSION_DURATION_MS,
  dbHandle?: AppDbHandle
): Promise<{ token: string; expiresAt: Date }> {
  const handle = await resolveDbHandle(dbHandle);
  const db = handle.drizzle;
  const rawBytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const rawToken = `${LOCAL_SESSION_PREFIX}${bytesToBase64Url(rawBytes)}`;
  const tokenHash = await hashSessionToken(rawToken);
  const nowMs = Date.now();
  const expiresAt = new Date(nowMs + expiresInMs);

  await db.insert(sessions).values({
    tokenHash,
    userId,
    expiresAt,
  });

  if (nowMs - lastPruneAt > SESSION_PRUNE_INTERVAL_MS) {
    lastPruneAt = nowMs;
    await pruneExpiredSessions(new Date(nowMs), handle).catch(() => {});
  }

  return { token: rawToken, expiresAt };
}

export async function verifyLocalSession(
  rawToken: string,
  dbHandle?: AppDbHandle
): Promise<User | null> {
  if (!rawToken.startsWith(LOCAL_SESSION_PREFIX)) {
    return null;
  }
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const tokenHash = await hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);

  return rows[0]?.user ?? null;
}

export async function recordRegisteredSessionToken(
  userId: number,
  rawToken: string,
  expiresAt: Date,
  dbHandle?: AppDbHandle
): Promise<void> {
  if (!rawToken) return;
  const handle = await resolveDbHandle(dbHandle);
  const tokenHash = await hashSessionToken(rawToken);
  await handle.drizzle.insert(sessions).values({
    tokenHash,
    userId,
    expiresAt,
  });
}

export async function verifyRegisteredJwtSession(
  rawToken: string,
  dbHandle?: AppDbHandle
): Promise<User | null> {
  if (!rawToken) return null;
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const tokenHash = await hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);

  return rows[0]?.user ?? null;
}

export async function revokeLocalSession(
  rawToken: string | undefined | null,
  dbHandle?: AppDbHandle
): Promise<void> {
  if (!rawToken || !rawToken.trim()) {
    return;
  }
  const { drizzle: db } = await resolveDbHandle(dbHandle);
  const tokenHash = await hashSessionToken(rawToken);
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
