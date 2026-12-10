import fs from "node:fs";
import path from "node:path";
import { config, ensureDataDirs } from "../config";
import { all, one, run } from "../db/client";
import { errors } from "../errors";
import { newId, nowIso, sha256Hex } from "../util";
import { decryptBytes, encryptBytes, isEncryptedEnvelope } from "../security/encryption";

export type BlobRecord = {
  id: string;
  sha256: string;
  size: number;
  mime: string;
  kind: string;
  ref_count: number;
  encryption_version: number;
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
  const secret = config.security.encryptionKey;
  const stored = secret ? encryptBytes(data, secret) : data;
  fs.writeFileSync(tmp, stored, { flag: "wx" });
  fs.renameSync(tmp, file);
  const rec: BlobRecord = {
    id: newId("blb"),
    sha256: sha,
    size: data.byteLength,
    mime,
    kind,
    ref_count: 1,
    encryption_version: secret ? 1 : 0,
    created_at: nowIso(),
  };
  run(
    "INSERT INTO blobs (id, sha256, size, mime, kind, ref_count, encryption_version, created_at) VALUES (?,?,?,?,?,?,?,?)",
    rec.id, rec.sha256, rec.size, rec.mime, rec.kind, rec.ref_count, rec.encryption_version, rec.created_at,
  );
  return rec;
}

export function readBlob(blobId: string): Buffer {
  const rec = one<BlobRecord>("SELECT * FROM blobs WHERE id = ?", blobId);
  if (!rec) throw errors.notFound("Blob not found");
  const file = blobPath(rec.sha256);
  if (!fs.existsSync(file)) throw errors.notFound("Blob content missing");
  const stored = fs.readFileSync(file);
  // Legacy plaintext (version 0) stays readable; encrypted envelopes decrypt when a key is set.
  const plain = config.security.encryptionKey && isEncryptedEnvelope(stored)
    ? decryptBytes(stored, config.security.encryptionKey)
    : stored;
  if (sha256Hex(plain) !== rec.sha256) {
    throw errors.validation("Blob integrity check failed");
  }
  return plain;
}

export function encryptExistingBlobs(): { encrypted: number; skipped: number; failed: number } {
  const secret = config.security.encryptionKey;
  if (!secret) return { encrypted: 0, skipped: 0, failed: 0 };
  const rows = all<BlobRecord>("SELECT * FROM blobs WHERE encryption_version = 0");
  let encrypted = 0;
  let failed = 0;
  for (const rec of rows) {
    try {
      const file = blobPath(rec.sha256);
      if (!fs.existsSync(file)) { failed += 1; continue; }
      const plain = fs.readFileSync(file);
      if (isEncryptedEnvelope(plain)) {
        run("UPDATE blobs SET encryption_version=1 WHERE id=?", rec.id);
        encrypted += 1;
        continue;
      }
      if (sha256Hex(plain) !== rec.sha256) { failed += 1; continue; }
      const tmp = `${file}.${process.pid}.enc.tmp`;
      fs.writeFileSync(tmp, encryptBytes(plain, secret), { flag: "wx" });
      fs.renameSync(tmp, file);
      run("UPDATE blobs SET encryption_version=1 WHERE id=?", rec.id);
      encrypted += 1;
    } catch {
      failed += 1;
    }
  }
  return { encrypted, skipped: 0, failed };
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
