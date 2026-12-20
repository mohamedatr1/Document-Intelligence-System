import { DatabaseSync } from "node:sqlite";
import { config, ensureDataDirs } from "../config";
import { MIGRATIONS } from "./schema";

declare global {
  // eslint-disable-next-line no-var
  var __docintelDb: DatabaseSync | undefined;
}

function open(): DatabaseSync {
  ensureDataDirs();
  const database = new DatabaseSync(config.dbPath);
  // Set the busy timeout first so concurrent openers (e.g. next build workers) wait instead of failing.
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec("PRAGMA journal_size_limit = 67108864");
  return database;
}

function bootstrap(database: DatabaseSync): void {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  for (const migration of MIGRATIONS) {
    const row = database.prepare("SELECT version FROM schema_migrations WHERE version = ?").get(migration.version);
    if (row) continue;
    database.exec("BEGIN");
    try {
      database.exec(migration.sql);
      database.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)").run(migration.version, migration.name, new Date().toISOString());
      database.exec("COMMIT");
    } catch (err) {
      database.exec("ROLLBACK");
      throw err;
    }
  }
}

export const db: DatabaseSync = globalThis.__docintelDb ?? (() => {
  const database = open();
  bootstrap(database);
  globalThis.__docintelDb = database;
  return database;
})();

export function withTransaction<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
}

export function one<T>(sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}

export function all<T>(sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}

export function run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number } {
  const r = db.prepare(sql).run(...(params as never[]));
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
}
