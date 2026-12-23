import fs from "node:fs";
import path from "node:path";
import { del as blobDel, get as blobGet, put as blobPut } from "@vercel/blob";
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

function useVercelBlob(): boolean {
  if (process.env.DOC_INTEL_BLOB_DRIVER === "local") return false;
  if (process.env.DOC_INTEL_BLOB_DRIVER === "vercel") return true;
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

function blobKey(sha256: string): string {
  const safe = /^[a-f0-9]{64}$/.test(sha256) ? sha256 : (() => { throw errors.validation("Invalid blob digest"); })();
  return `blobs/${safe.slice(0, 2)}/${safe}`;
}

function localBlobPath(sha256: string): string {
  return path.join(config.blobDir, blobKey(sha256));
}

async function writeStored(key: string, sha256: string, stored: Buffer, mime: string): Promise<void> {
  if (useVercelBlob()) {
    await blobPut(key, stored, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: mime,
    });
    return;
  }
  ensureDataDirs();
  const file = localBlobPath(sha256);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, stored, { flag: "wx" });
  fs.renameSync(tmp, file);
}

async function readStored(sha256: string): Promise<Buffer> {
  if (useVercelBlob()) {
    // Private blob reads can briefly return 404 right after a write or after a previous
    // workspace released a content-addressed object; retry briefly before failing the stage.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const result = await blobGet(blobKey(sha256), { access: "private" });
        if (result && result.statusCode === 200 && result.stream) {
          return Buffer.from(await new Response(result.stream).arrayBuffer());
        }
      } catch {
        /* retry below */
      }
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
    throw errors.notFound("Blob content missing");
  }
  const file = localBlobPath(sha256);
  if (!fs.existsSync(file)) throw errors.notFound("Blob content missing");
  return fs.readFileSync(file);
}

async function deleteStored(sha256: string): Promise<void> {
  if (useVercelBlob()) {
    try { await blobDel(blobKey(sha256)); } catch { /* already gone */ }
    return;
  }
  try { fs.unlinkSync(localBlobPath(sha256)); } catch { /* already gone */ }
}

export async function putBlob(data: Buffer, mime: string, kind: "original" | "page_image" | "derived"): Promise<BlobRecord> {
  const sha = sha256Hex(data);
  const secret = config.security.encryptionKey;
  const existing = await one<BlobRecord>("SELECT * FROM blobs WHERE sha256 = ?", sha);
  if (existing) {
    const storedExisting = existing.encryption_version === 1 && secret ? encryptBytes(data, secret) : data;
    // Content-addressed objects can be shared across workspaces; re-materializing the stored
    // bytes self-heals a missing object after an interrupted cleanup or storage eviction.
    await writeStored(blobKey(sha), sha, storedExisting, mime);
    await run("UPDATE blobs SET ref_count = ref_count + 1 WHERE id = ?", existing.id);
    return { ...existing, ref_count: existing.ref_count + 1 };
  }
  const stored = secret ? encryptBytes(data, secret) : data;
  await writeStored(blobKey(sha), sha, stored, mime);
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
  await run(
    "INSERT INTO blobs (id, sha256, size, mime, kind, ref_count, encryption_version, created_at) VALUES (?,?,?,?,?,?,?,?)",
    rec.id, rec.sha256, rec.size, rec.mime, rec.kind, rec.ref_count, rec.encryption_version, rec.created_at,
  );
  return rec;
}

export async function readBlob(blobId: string): Promise<Buffer> {
  const rec = await one<BlobRecord>("SELECT * FROM blobs WHERE id = ?", blobId);
  if (!rec) throw errors.notFound("Blob not found");
  const stored = await readStored(rec.sha256);
  // Legacy plaintext (version 0) stays readable; encrypted envelopes decrypt when a key is set.
  const plain = config.security.encryptionKey && isEncryptedEnvelope(stored)
    ? decryptBytes(stored, config.security.encryptionKey)
    : stored;
  if (sha256Hex(plain) !== rec.sha256) {
    throw errors.validation("Blob integrity check failed");
  }
  return plain;
}

export async function encryptExistingBlobs(): Promise<{ encrypted: number; skipped: number; failed: number }> {
  const secret = config.security.encryptionKey;
  if (!secret) return { encrypted: 0, skipped: 0, failed: 0 };
  const rows = await all<BlobRecord>("SELECT * FROM blobs WHERE encryption_version = 0");
  let encrypted = 0;
  let failed = 0;
  for (const rec of rows) {
    try {
      const stored = await readStored(rec.sha256);
      if (isEncryptedEnvelope(stored)) {
        await run("UPDATE blobs SET encryption_version=1 WHERE id=?", rec.id);
        encrypted += 1;
        continue;
      }
      if (sha256Hex(stored) !== rec.sha256) { failed += 1; continue; }
      await writeStored(blobKey(rec.sha256), rec.sha256, encryptBytes(stored, secret), rec.mime);
      await run("UPDATE blobs SET encryption_version=1 WHERE id=?", rec.id);
      encrypted += 1;
    } catch {
      failed += 1;
    }
  }
  return { encrypted, skipped: 0, failed };
}

export async function blobById(blobId: string): Promise<BlobRecord | undefined> {
  return one<BlobRecord>("SELECT * FROM blobs WHERE id = ?", blobId);
}

export async function releaseBlob(blobId: string): Promise<void> {
  const rec = await one<BlobRecord>("SELECT * FROM blobs WHERE id = ?", blobId);
  if (!rec) return;
  if (rec.ref_count <= 1) {
    await deleteStored(rec.sha256);
    await run("DELETE FROM blobs WHERE id = ?", blobId);
  } else {
    await run("UPDATE blobs SET ref_count = ref_count - 1 WHERE id = ?", blobId);
  }
}

export function quarantineBytes(data: Buffer, reason: string): string {
  ensureDataDirs();
  const name = `${Date.now()}-${sha256Hex(data).slice(0, 12)}.bin`;
  fs.writeFileSync(path.join(config.quarantineDir, name), data);
  fs.writeFileSync(path.join(config.quarantineDir, `${name}.reason.txt`), reason);
  return name;
}

export async function storageStats() {
  const originals = await one<{ c: number; bytes: number | null }>("SELECT COUNT(*) c, SUM(size) bytes FROM blobs WHERE kind='original'");
  const images = await one<{ c: number; bytes: number | null }>("SELECT COUNT(*) c, SUM(size) bytes FROM blobs WHERE kind='page_image'");
  const total = await all<{ n: number }>("SELECT COUNT(*) n FROM documents WHERE deleted_at IS NULL");
  return {
    originalBlobs: originals?.c ?? 0,
    originalBytes: originals?.bytes ?? 0,
    pageImages: images?.c ?? 0,
    pageImageBytes: images?.bytes ?? 0,
    activeDocuments: total[0]?.n ?? 0,
    dataDir: config.dataDir,
  };
}
