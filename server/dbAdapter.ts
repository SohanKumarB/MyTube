import { AsyncLocalStorage } from "node:async_hooks";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "../drizzle/schema";

const scopedDbStorage = new AsyncLocalStorage<AppDbHandle>();

export type AppDrizzleDb = BaseSQLiteDatabase<"async", unknown, typeof schema>;

export interface SqlStatement {
  sql: string;
  params?: unknown[];
}

export interface SqlRunResult {
  changes: number;
}

export interface RawDbClient {
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  run(sql: string, params?: unknown[]): Promise<SqlRunResult>;
  batch(statements: readonly SqlStatement[]): Promise<SqlRunResult[]>;
}

export interface AppDbHandle {
  kind: "node-sqlite" | "d1";
  drizzle: AppDrizzleDb;
  raw: RawDbClient;
}

type DbHandleProvider = () => Promise<AppDbHandle>;

let defaultDbHandleProvider: DbHandleProvider | null = null;

export function registerDefaultDbHandleProvider(provider: DbHandleProvider): void {
  defaultDbHandleProvider = provider;
}

export function runWithDbHandle<T>(handle: AppDbHandle, fn: () => T): T {
  return scopedDbStorage.run(handle, fn);
}

export async function resolveDbHandle(override?: AppDbHandle): Promise<AppDbHandle> {
  if (override) return override;
  const scoped = scopedDbStorage.getStore();
  if (scoped) return scoped;
  if (!defaultDbHandleProvider) {
    throw new Error(
      "Database handle is not initialized. Pass an explicit D1 dbHandle in Workers or initialize Node SQLite via server/db.ts."
    );
  }
  return defaultDbHandleProvider();
}

function collectErrorChain(error: unknown): { codes: string[]; message: string } {
  const codes: string[] = [];
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const rec = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof rec.code === "string" && rec.code.length > 0) {
      codes.push(rec.code);
    }
    if (typeof rec.message === "string" && rec.message.length > 0) {
      messages.push(rec.message);
    }
    current = rec.cause;
  }
  return { codes, message: messages.join(" | ") };
}

export function isSqliteUniqueError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { codes, message } = collectErrorChain(error);
  return (
    codes.includes("SQLITE_CONSTRAINT_UNIQUE") ||
    message.toLowerCase().includes("unique constraint failed")
  );
}

export function getUniqueConstraintField(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  return collectErrorChain(error).message.toLowerCase();
}
