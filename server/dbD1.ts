import { drizzle, type AnyD1Database } from "drizzle-orm/d1";
import * as schema from "../drizzle/schema";
import type { AppDbHandle, AppDrizzleDb, RawDbClient, SqlRunResult, SqlStatement } from "./dbAdapter";

function createD1RawClient(d1: AnyD1Database): RawDbClient {
  const bindStatement = (stmt: SqlStatement) => {
    const prepared = d1.prepare(stmt.sql);
    const params = stmt.params ?? [];
    return params.length > 0 ? prepared.bind(...params) : prepared;
  };

  return {
    async all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
      const result = await bindStatement({ sql, params }).all<T>();
      return result.results ?? [];
    },
    async get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null> {
      const row = await bindStatement({ sql, params }).first<T>();
      return row ?? null;
    },
    async run(sql: string, params?: unknown[]): Promise<SqlRunResult> {
      const res = await bindStatement({ sql, params }).run();
      return { changes: Number(res.meta?.changes ?? 0) };
    },
    async batch(statements: readonly SqlStatement[]): Promise<SqlRunResult[]> {
      if (statements.length === 0) return [];
      const prepared = statements.map((stmt) => bindStatement(stmt));
      const results = (await d1.batch(
        prepared as Parameters<AnyD1Database["batch"]>[0]
      )) as Array<{ meta?: { changes?: number } }>;
      return results.map((res) => ({ changes: Number(res.meta?.changes ?? 0) }));
    },
  };
}

export function createD1DbHandle(d1: AnyD1Database): AppDbHandle {
  const db = drizzle(d1, { schema }) as unknown as AppDrizzleDb;
  return {
    kind: "d1",
    drizzle: db,
    raw: createD1RawClient(d1),
  };
}
