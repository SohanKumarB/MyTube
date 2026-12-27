import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import path from "node:path";
import * as schema from "../drizzle/schema";
import { ENV } from "./_core/env";
import {
  registerDefaultDbHandleProvider,
  type AppDbHandle,
  type AppDrizzleDb,
  type RawDbClient,
  type SqlRunResult,
  type SqlStatement,
} from "./dbAdapter";
import { registerDefaultMediaDeleteHandler, seedDefaultCategories } from "./dbCore";
import { deleteMediaFile } from "./mediaStorage";

export * from "./dbCore";

export type AppDatabase = BetterSQLite3Database<typeof schema>;

let _sqlite: Database.Database | null = null;
let _db: AppDatabase | null = null;
let _currentPath: string | null = null;

function createNodeRawClient(sqlite: Database.Database): RawDbClient {
  return {
    async all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
      return sqlite.prepare(sql).all(...(params ?? [])) as T[];
    },
    async get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null> {
      const row = sqlite.prepare(sql).get(...(params ?? [])) as T | undefined;
      return row ?? null;
    },
    async run(sql: string, params?: unknown[]): Promise<SqlRunResult> {
      const res = sqlite.prepare(sql).run(...(params ?? []));
      return { changes: res.changes };
    },
    async batch(statements: readonly SqlStatement[]): Promise<SqlRunResult[]> {
      if (statements.length === 0) return [];
      const runBatch = sqlite.transaction((stmts: readonly SqlStatement[]) =>
        stmts.map((stmt) => {
          const res = sqlite.prepare(stmt.sql).run(...(stmt.params ?? []));
          return { changes: res.changes };
        })
      );
      return runBatch(statements);
    },
  };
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

export async function getNodeDbHandle(): Promise<AppDbHandle> {
  const db = await getDb();
  if (!_sqlite) {
    throw new Error("SQLite client unavailable.");
  }
  return {
    kind: "node-sqlite",
    drizzle: db as unknown as AppDrizzleDb,
    raw: createNodeRawClient(_sqlite),
  };
}

export function getSqliteClient(): Database.Database | null {
  return _sqlite;
}

export function closeDb(): void {
  if (_sqlite) {
    try {
      _sqlite.pragma("wal_checkpoint(TRUNCATE)");
    } catch {
      // Ignore checkpoint errors during teardown (e.g., read-only or closed handles).
    }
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

  await seedDefaultCategories(await getNodeDbHandle());
  return db;
}

registerDefaultDbHandleProvider(getNodeDbHandle);
registerDefaultMediaDeleteHandler(deleteMediaFile);
