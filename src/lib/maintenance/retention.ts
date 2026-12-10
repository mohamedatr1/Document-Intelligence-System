import { all, one, run, withTransaction } from "../db/client";
import { nowIso, safeJsonParse } from "../util";
import { releaseBlob } from "../storage/blob-store";
import { recordAudit } from "../observability/audit";
import { config } from "../config";
import fs from "node:fs";

export type RetentionReport = {
  orgId: string;
  retentionDays: number;
  purgedDocuments: number;
  releasedBlobs: number;
  expiredSessions: number;
  expiredIdempotencyKeys: number;
  expiredMetrics: number;
  orphanBlobsRemoved: number;
};

function purgeDocument(documentId: string): { blobIds: string[] } {
  const versions = all<{ blob_id: string }>("SELECT blob_id FROM document_versions WHERE document_id = ?", documentId);
  const pages = all<{ image_blob_id: string | null }>(
    "SELECT p.image_blob_id FROM pages p JOIN document_versions v ON v.id = p.document_version_id WHERE v.document_id = ? AND p.image_blob_id IS NOT NULL",
    documentId,
  );
  run("DELETE FROM documents WHERE id = ?", documentId);
  return { blobIds: [...versions.map((v) => v.blob_id), ...pages.map((p) => p.image_blob_id!).filter(Boolean)] };
}

export function runRetention(): RetentionReport[] {
  const orgs = all<{ id: string }>("SELECT id FROM orgs");
  const reports: RetentionReport[] = [];
  const now = nowIso();

  for (const org of orgs) {
    const setting = one<{ value_json: string }>("SELECT value_json FROM org_settings WHERE org_id = ? AND key = 'retention'", org.id);
    const retentionDays = safeJsonParse<{ retentionDays?: number }>(setting?.value_json ?? null, {}).retentionDays ?? 365;
    const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();

    const documents = all<{ id: string }>(
      "SELECT id FROM documents WHERE org_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?",
      org.id, cutoff,
    );
    let released = 0;
    withTransaction(() => {
      for (const doc of documents) {
        const { blobIds } = purgeDocument(doc.id);
        for (const blobId of blobIds) {
          releaseBlob(blobId);
          released += 1;
        }
        recordAudit({
          orgId: org.id,
          actor: { type: "system" },
          action: "document.purged",
          entityType: "document",
          entityId: doc.id,
          metadata: { retentionDays, policy: "soft-deleted documents past retention are irreversibly removed" },
        });
      }
    });

    const idleCutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const sessions = run("DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?", now, idleCutoff).changes;
    run("DELETE FROM login_attempts WHERE updated_at < ?", idleCutoff);
    run("DELETE FROM rate_limits WHERE updated_at < ?", new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString());
    const idempotency = run("DELETE FROM idempotency_keys WHERE created_at < ?", new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()).changes;
    const metrics = run("DELETE FROM metric_events WHERE created_at < ?", new Date(Date.now() - 180 * 24 * 3600 * 1000).toISOString()).changes;

    reports.push({
      orgId: org.id,
      retentionDays,
      purgedDocuments: documents.length,
      releasedBlobs: released,
      expiredSessions: sessions,
      expiredIdempotencyKeys: idempotency,
      expiredMetrics: metrics,
      orphanBlobsRemoved: 0,
    });
  }

  // Remove content-addressed blobs with no remaining references (e.g. after cascade deletes).
  let orphanBlobsRemoved = 0;
  const orphans = all<{ id: string; sha256: string }>("SELECT id, sha256 FROM blobs WHERE ref_count <= 0");
  for (const orphan of orphans) {
    releaseBlob(orphan.id);
    orphanBlobsRemoved += 1;
  }
  for (const report of reports) report.orphanBlobsRemoved = orphanBlobsRemoved;

  if (reports.some((r) => r.purgedDocuments > 0)) {
    for (const r of reports) {
      if (r.purgedDocuments > 0) {
        recordAudit({
          orgId: r.orgId,
          actor: { type: "system" },
          action: "retention.purge_completed",
          entityType: "organization",
          entityId: r.orgId,
          metadata: { ...r },
        });
      }
    }
  }
  return reports;
}

export function storageFootprint(): { dataDir: string; dbBytes: number; blobBytes: number; blobCount: number; pageImages: number } {
  let blobBytes = 0;
  let blobCount = 0;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(p);
      else {
        blobBytes += fs.statSync(p).size;
        blobCount += 1;
      }
    }
  };
  walk(config.blobDir);
  const dbBytes = fs.existsSync(config.dbPath) ? fs.statSync(config.dbPath).size : 0;
  const pageImages = one<{ c: number }>("SELECT COUNT(*) c FROM pages WHERE image_blob_id IS NOT NULL")?.c ?? 0;
  return { dataDir: config.dataDir, dbBytes, blobBytes, blobCount, pageImages };
}
