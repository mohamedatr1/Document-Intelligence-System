import fs from "node:fs";
import path from "node:path";
import { all, closeDb, one, run } from "../src/lib/db/client";
import { fkOrderedTables, listTableColumns, quoteIdent, sha256File, type BackupManifest } from "./lib/logical-backup";

async function main() {
  const input = process.argv[2];
  if (!input) throw new Error("Usage: npx tsx scripts/restore-postgres.ts <backup-directory>");
  const inDir = path.resolve(input);
  const manifest = JSON.parse(fs.readFileSync(path.join(inDir, "manifest.json"), "utf8")) as BackupManifest;
  const manifestByTable = new Map<string, BackupManifest["tables"][number] & { resolvedFile: string }>();
  for (const entry of manifest.tables) {
    const file = path.resolve(inDir, entry.file);
    if (!file.startsWith(inDir + path.sep)) throw new Error(`Unsafe backup path: ${entry.file}`);
    if (!fs.existsSync(file)) throw new Error(`Missing backup file: ${entry.file}`);
    if (sha256File(file) !== entry.sha256) throw new Error(`Checksum mismatch: ${entry.file}`);
    manifestByTable.set(entry.table, { ...entry, resolvedFile: file });
  }
  const ordered = await fkOrderedTables();
  const missing = manifest.tables.filter((entry) => !ordered.includes(entry.table));
  if (missing.length) throw new Error(`Target schema is missing tables: ${missing.map((entry) => entry.table).join(", ")}`);

  const truncateList = ordered.map(quoteIdent).join(", ");
  await run(`TRUNCATE TABLE ${truncateList} RESTART IDENTITY CASCADE`);

  let restoredRows = 0;
  for (const table of ordered) {
    const entry = manifestByTable.get(table);
    if (!entry) continue;
    const rows = JSON.parse(fs.readFileSync(entry.resolvedFile, "utf8")) as unknown[];
    if (!rows.length) continue;
    const columns = (await listTableColumns(table)).filter((column) => !column.isGenerated);
    const hasIdentity = columns.some((column) => column.isIdentity);
    const columnList = columns.map((column) => quoteIdent(column.name)).join(", ");
    const selectList = columns.map((column) => `r.${quoteIdent(column.name)}`).join(", ");
    await run(
      `INSERT INTO ${quoteIdent(table)} (${columnList}) ${hasIdentity ? "OVERRIDING SYSTEM VALUE " : ""}
       SELECT ${selectList} FROM json_populate_recordset(NULL::${quoteIdent(table)}, ?::json) AS r`,
      JSON.stringify(rows),
    );
    restoredRows += rows.length;
  }

  const identityColumns = await all<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND is_identity = 'YES'`,
  );
  for (const item of identityColumns) {
    const maxRow = await one<{ max_id: number | null }>(
      `SELECT MAX(${quoteIdent(item.column_name)})::bigint AS max_id FROM ${quoteIdent(item.table_name)}`,
    );
    const maxId = maxRow?.max_id ?? null;
    if (maxId === null) {
      await run("SELECT setval(pg_get_serial_sequence(?, ?), 1, false)", item.table_name, item.column_name);
    } else {
      await run("SELECT setval(pg_get_serial_sequence(?, ?), ?, true)", item.table_name, item.column_name, maxId);
    }
  }

  const mismatches: string[] = [];
  for (const entry of manifest.tables) {
    const count = await one<{ c: number }>(`SELECT COUNT(*)::int AS c FROM ${quoteIdent(entry.table)}`);
    if ((count?.c ?? 0) !== entry.rows) mismatches.push(`${entry.table}: expected ${entry.rows}, got ${count?.c ?? 0}`);
  }
  if (mismatches.length) throw new Error(`Restore verification failed: ${mismatches.join("; ")}`);
  console.log(JSON.stringify({
    ok: true,
    restoredFrom: inDir,
    createdAt: manifest.createdAt,
    database: manifest.database,
    tables: manifest.tables.length,
    restoredRows,
  }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}).finally(async () => {
  await closeDb();
});
