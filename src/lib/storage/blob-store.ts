import fs from "node:fs";
import path from "node:path";
import { config, ensureDataDirs } from "../config";
import { all, one, run } from "../db/client";
import { errors } from "../errors";
import { newId, nowIso, sha256Hex } from "../util";

export type BlobRecord = {
  id: string;
  sha256: string;
  size: number;
  mime: string;
  kind: string;
  ref_count: number;
  created_at: string;
};

function blobPath(sha256: string): string {
  // Content-addressed, sharded by hash prefix, never derived from user input.
  const safe = /^[a-f0-9]{64}$/.test(sha256) ? sha256 : (() => { throw errors.validation("Invalid blob digest"); })();
  const dir = path.join(config.blobDir, safe.slice(0, 2));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, safe);
}

export function putBlob(data: Buffer, mime: string, kind: "original" | "page_image" | "derived"): BlobRecord {
  ensureDataDirs();
  const sha = sha256Hex(data);
  const existing = one<BlobRecord>("SELECT * FROM blobs WHERE sha256 = ?", sha);
  if (existing) {
    run("UPDATE blobs SET ref_count = ref_count + 1 WHERE id = ?", existing.id);
    return { ...existing, ref_count: existing.ref_count + 1 };
  }
  const file = blobPath(sha);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, { flag: "wx" });
  fs.renameSync(tmp, file);
  const rec: BlobRecord = {
    id: newId("blb"),
    sha256: sha,
    size: data.byteLength,
    mime,
    kind,
    ref_count: 1,
    created_at: nowIso(),
  };
  run(
    "INSERT INTO blobs (id, sha256, size, mime, kind, ref_count, created_at) VALUES (?,?,?,?,?,?,?)",
    rec.id, rec.sha256, rec.size, rec.mime, rec.kind, rec.ref_count, rec.created_at,
  );
  return rec;
}

export function readBlob(blobId: string): Buffer {
  const rec = one<BlobRecord>("SELECT * FROM blobs WHERE id = ?", blobId);
  if (!rec) throw errors.notFound("Blob not found");
  const file = blobPath(rec.sha256);
  if (!fs.existsSync(file)) throw errors.notFound("Blob content missing");
  return fs.readFileSync(file);
}

export function blobById(blobId: string): BlobRecord | undefined {
  return one<BlobRecord>("SELECT * FROM blobs WHERE id = ?", blobId);
}

export function releaseBlob(blobId: string): void {
  const rec = one<BlobRecord>("SELECT * FROM blobs WHERE id = ?", blobId);
  if (!rec) return;
  if (rec.ref_count <= 1) {
    const p = blobPath(rec.sha256);
    try { fs.unlinkSync(p); } catch { /* already gone */ }
    run("DELETE FROM blobs WHERE id = ?", blobId);
  } else {
    run("UPDATE blobs SET ref_count = ref_count - 1 WHERE id = ?", blobId);
  }
}

export function quarantineBytes(data: Buffer, reason: string): string {
  ensureDataDirs();
  const name = `${Date.now()}-${sha256Hex(data).slice(0, 12)}.bin`;
  fs.writeFileSync(path.join(config.quarantineDir, name), data);
  fs.writeFileSync(path.join(config.quarantineDir, `${name}.reason.txt`), reason);
  return name;
}

export function storageStats() {
  const originals = one<{ c: number; bytes: number | null }>("SELECT COUNT(*) c, SUM(size) bytes FROM blobs WHERE kind='original'");
  const images = one<{ c: number; bytes: number | null }>("SELECT COUNT(*) c, SUM(size) bytes FROM blobs WHERE kind='page_image'");
  const total = all<{ n: number }>("SELECT COUNT(*) n FROM documents WHERE deleted_at IS NULL");
  return {
    originalBlobs: originals?.c ?? 0,
    originalBytes: originals?.bytes ?? 0,
    pageImages: images?.c ?? 0,
    pageImageBytes: images?.bytes ?? 0,
    activeDocuments: total[0]?.n ?? 0,
    dataDir: config.dataDir,
  };
}
