import fs from "node:fs";
import path from "node:path";
import { closeDb, one } from "../src/lib/db/client";
import { exportTableRows, listPublicTables, sha256File, type BackupManifest } from "./lib/logical-backup";

function databaseName(): string {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "") || "database";
  } catch {
    return "database";
  }
}

async function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const outDir = outIndex >= 0 && args[outIndex + 1]
    ? path.resolve(args[outIndex + 1])
    : path.resolve("backups", `postgres-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  const tablesDir = path.resolve(outDir, "tables");
  fs.mkdirSync(tablesDir, { recursive: true });
  const tables = await listPublicTables();
  const manifest: BackupManifest = {
    createdAt: new Date().toISOString(),
    database: databaseName(),
    tables: [],
    totalRows: 0,
  };
  for (const table of tables) {
    const rows = await exportTableRows(table);
    const target = path.resolve(tablesDir, `${table}.json`);
    if (!target.startsWith(tablesDir + path.sep)) throw new Error(`Unsafe table name: ${table}`);
    const file = path.join("tables", `${table}.json`);
    fs.writeFileSync(target, JSON.stringify(rows));
    const digest = sha256File(target);
    manifest.tables.push({ table, rows: rows.length, file, sha256: digest });
    manifest.totalRows += rows.length;
  }
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  const migrations = await one<{ v: number | null }>("SELECT MAX(version) v FROM schema_migrations");
  console.log(JSON.stringify({
    ok: true,
    outDir,
    database: manifest.database,
    schemaVersion: migrations?.v ?? null,
    tables: manifest.tables.length,
    totalRows: manifest.totalRows,
  }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}).finally(async () => {
  await closeDb();
});
