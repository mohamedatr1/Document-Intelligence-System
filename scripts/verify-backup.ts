import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const backupDir = process.argv[2];
if (!backupDir) {
  console.error("Usage: npm run backup:verify -- backups/<timestamp>");
  process.exit(2);
}

const resolved = path.resolve(backupDir);
const dbPath = path.join(resolved, "docintel.db");
const manifestPath = path.join(resolved, "manifest.json");
if (!fs.existsSync(dbPath)) throw new Error(`Backup database not found: ${dbPath}`);
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : null;

const db = new DatabaseSync(dbPath, { readOnly: true });
const integrity = db.prepare("PRAGMA integrity_check").get() as Record<string, unknown>;
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
const migrations = db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all();
const counts = {
  documents: (db.prepare("SELECT COUNT(*) c FROM documents").get() as { c: number }).c,
  blobs: (db.prepare("SELECT COUNT(*) c FROM blobs").get() as { c: number }).c,
  approvals: (db.prepare("SELECT COUNT(*) c FROM approvals").get() as { c: number }).c,
};
db.close();

let missingBlobs = 0;
let verifiedBlobs = 0;
const blobDir = path.join(resolved, "blobs");
if (fs.existsSync(blobDir)) {
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else verifiedBlobs += 1;
    }
  };
  walk(blobDir);
} else {
  missingBlobs = 1;
}

const result = {
  backupDir: resolved,
  integrity,
  schemaVersion: migrations.length ? migrations[migrations.length - 1] : null,
  tables: tables.length,
  counts,
  blobFiles: verifiedBlobs,
  missingBlobDir: missingBlobs === 1,
  manifestCreatedAt: (manifest as { createdAt?: string } | null)?.createdAt ?? null,
};

console.log(JSON.stringify(result, null, 2));
const integrityValue = Object.values(integrity)[0];
if (integrityValue !== "ok") {
  console.error("Integrity check failed");
  process.exit(2);
}
