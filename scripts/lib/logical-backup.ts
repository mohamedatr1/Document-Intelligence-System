import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { all, one, run } from "../../src/lib/db/client";

export type TableBackup = {
  table: string;
  rows: number;
  file: string;
  sha256: string;
};

export type BackupManifest = {
  createdAt: string;
  database: string;
  tables: TableBackup[];
  totalRows: number;
};

export function quoteIdent(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export async function listPublicTables(): Promise<string[]> {
  const rows = await all<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
  );
  return rows.map((row) => row.tablename);
}

export async function listTableColumns(table: string): Promise<{ name: string; isIdentity: boolean; isGenerated: boolean }[]> {
  const rows = await all<{ column_name: string; is_identity: string; is_generated: string; is_generated_identity?: string }>(
    `SELECT column_name, is_identity, is_generated
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ?
     ORDER BY ordinal_position`,
    table,
  );
  return rows.map((row) => ({
    name: row.column_name,
    isIdentity: row.is_identity === "YES",
    isGenerated: row.is_generated === "ALWAYS",
  }));
}

export async function fkOrderedTables(): Promise<string[]> {
  const tables = await listPublicTables();
  const edges = await all<{ child: string; parent: string }>(
    `SELECT DISTINCT tc.table_name AS child, ccu.table_name AS parent
     FROM information_schema.table_constraints tc
     JOIN information_schema.constraint_column_usage ccu
       ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.constraint_schema
     WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`,
  );
  const deps = new Map<string, Set<string>>();
  for (const table of tables) deps.set(table, new Set());
  for (const edge of edges) {
    if (edge.child === edge.parent || !deps.has(edge.child) || !deps.has(edge.parent)) continue;
    deps.get(edge.child)!.add(edge.parent);
  }
  const ordered: string[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(table: string): void {
    if (visited.has(table)) return;
    if (visiting.has(table)) throw new Error(`Foreign-key cycle detected involving ${table}`);
    visiting.add(table);
    for (const dep of deps.get(table) ?? []) visit(dep);
    visiting.delete(table);
    visited.add(table);
    ordered.push(table);
  }
  for (const table of tables) visit(table);
  return ordered;
}

export async function exportTableRows(table: string): Promise<unknown[]> {
  const rows = await one<{ rows: unknown[] | null }>(
    `SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) AS rows FROM (SELECT * FROM ${quoteIdent(table)} ORDER BY 1) t`,
  );
  return rows?.rows ?? [];
}
