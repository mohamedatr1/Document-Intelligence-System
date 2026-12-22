import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { config } from "../src/lib/config";
import { storageFootprint } from "../src/lib/maintenance/retention";

const destination = process.argv[2] ?? path.join(process.cwd(), "backups", new Date().toISOString().replace(/[:.]/g, "-"));
const backupDir = path.resolve(destination);
fs.mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString();
const dbBackup = path.join(backupDir, "docintel.db");
if (fs.existsSync(config.dbPath)) {
  try {
    execFileSync("sqlite3", [config.dbPath, `.backup '${dbBackup.replace(/'/g, "''")}'`], { stdio: "inherit" });
  } catch {
    // Fallback for hosts without the sqlite3 CLI: use Node's built-in SQLite backup via VACUUM INTO.
    const { DatabaseSync } = await import("node:sqlite");
    const source = new DatabaseSync(config.dbPath, { readOnly: true });
    try {
      source.exec(`VACUUM INTO '${dbBackup.replace(/'/g, "''")}'`);
    } finally {
      source.close();
    }
  }
} else {
  throw new Error(`Database not found at ${config.dbPath}`);
}

const blobsSource = path.resolve(config.dataDir, "blobs");
const blobsBackup = path.join(backupDir, "blobs");
if (process.platform === "win32") {
  try {
    execFileSync("robocopy", [blobsSource, blobsBackup, "/MIR", "/R:2", "/W:1"], { stdio: "inherit" });
  } catch (err) {
    // robocopy exits 1 when files are copied successfully; treat 0-7 as success.
    const code = (err as { status?: number }).status ?? 0;
    if (code > 7) throw err;
  }
} else {
  execFileSync("cp", ["-a", blobsSource, blobsBackup], { stdio: "inherit" });
}

const manifest = {
  createdAt: stamp,
  host: process.env.HOSTNAME ?? null,
  database: path.basename(dbBackup),
  blobs: "blobs/",
  dataDir: config.dataDir,
  encryptionEnabled: Boolean(config.security.encryptionKey),
  footprint: await storageFootprint(),
  note: "Restore by stopping writers, restoring the SQLite backup, then replacing data/blobs. Verify /api/health/live and one document preview before reopening traffic.",
};
fs.writeFileSync(path.join(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify(manifest, null, 2));
