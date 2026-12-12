import Database from "better-sqlite3";
import { asc, eq } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import path from "node:path";
import * as schema from "../drizzle/schema";
import { categories, users, type InsertUser } from "../drizzle/schema";
import { ENV } from "./_core/env";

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
  const db = drizzle(client, { schema });
  return { client, db };
}

/**
 * Lazily returns the SQLite Drizzle database instance.
 */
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

/**
 * Runs Drizzle SQLite migrations and seeds baseline lookup data idempotently.
 */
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
