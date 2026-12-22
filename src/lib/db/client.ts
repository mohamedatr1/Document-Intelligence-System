import { AsyncLocalStorage } from "node:async_hooks";
import { Pool, types } from "@neondatabase/serverless";
import "../config";
import { MIGRATIONS } from "./schema";

type Queryable = { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }> };

declare global {
  // eslint-disable-next-line no-var
  var __docintelPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __docintelSchemaReady: Promise<void> | undefined;
}

// Neon/Postgres returns int8 (count/sum/max) and numeric as strings by default.
// The application treats them as JS numbers; keep that contract by parsing them.
types.setTypeParser(20, (value: string) => Number(value));
types.setTypeParser(1700, (value: string) => Number(value));

function connectionString(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return url;
}

function getPool(): Pool {
  if (!globalThis.__docintelPool) {
    const pool = new Pool({
      connectionString: connectionString(),
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 15_000,
    });
    pool.on("error", (err: Error) => {
      console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", event: "db.pool_error", error: err.message }));
    });
    globalThis.__docintelPool = pool;
  }
  return globalThis.__docintelPool;
}

/**
 * Translate SQLite-style `?` placeholders to Postgres `$1..$n` while leaving
 * quoted string/identifier literals untouched. Keeps the existing query surface
 * readable and avoids a risky hand-rewrite of every query string.
 */
export function translateSql(sql: string): string {
  let index = 0;
  let out = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) {
          out += sql[i + 1];
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "?") {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function splitStatements(sql: string): string[] {
  return sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

async function runMigrations(): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize cold-start migrations across serverless instances.
    await client.query("SELECT pg_advisory_xact_lock(742001)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    for (const migration of MIGRATIONS) {
      const existing = await client.query("SELECT version FROM schema_migrations WHERE version = $1", [migration.version]);
      if (existing.rows.length) continue;
      for (const statement of splitStatements(migration.sql)) {
        await client.query(statement);
      }
      await client.query(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1,$2,$3)",
        [migration.version, migration.name, new Date().toISOString()],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

export function ensureSchema(): Promise<void> {
  if (!globalThis.__docintelSchemaReady) {
    globalThis.__docintelSchemaReady = runMigrations().catch((err) => {
      globalThis.__docintelSchemaReady = undefined;
      throw err;
    });
  }
  return globalThis.__docintelSchemaReady;
}

export async function migrate(): Promise<{ current: number }> {
  await ensureSchema();
  const result = await all<{ v: number | null }>("SELECT MAX(version) v FROM schema_migrations");
  return { current: result[0]?.v ?? 0 };
}

const txStorage = new AsyncLocalStorage<Queryable>();

async function activeClient(): Promise<Queryable> {
  return txStorage.getStore() ?? getPool();
}

async function queryRows<T>(sql: string, params: unknown[]): Promise<T[]> {
  await ensureSchema();
  const client = await activeClient();
  const result = await client.query(translateSql(sql), params.map((p) => (p === undefined ? null : p)));
  return result.rows as T[];
}

export async function withTransaction<T>(fn: () => Promise<T> | T): Promise<T> {
  await ensureSchema();
  if (txStorage.getStore()) return await fn();
  const client = await getPool().connect();
  const transactional: Queryable = {
    query: (text, values) => client.query(text, values as never[]),
  };
  try {
    await client.query("BEGIN");
    const result = await txStorage.run(transactional, async () => await fn());
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

export async function one<T>(sql: string, ...params: unknown[]): Promise<T | undefined> {
  const rows = await queryRows<T>(sql, params);
  return rows[0];
}

export async function all<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  return queryRows<T>(sql, params);
}

export async function run(sql: string, ...params: unknown[]): Promise<{ changes: number; lastInsertRowid: number }> {
  await ensureSchema();
  const client = await activeClient();
  const result = await client.query(translateSql(sql), params.map((p) => (p === undefined ? null : p)));
  return { changes: result.rowCount ?? 0, lastInsertRowid: 0 };
}

export async function ensureDatabaseReady(): Promise<void> {
  await ensureSchema();
  await queryRows("SELECT 1", []);
}

export async function closeDb(): Promise<void> {
  if (globalThis.__docintelPool) {
    await globalThis.__docintelPool.end();
    globalThis.__docintelPool = undefined;
    globalThis.__docintelSchemaReady = undefined;
  }
}
