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

async function purgeDocument(documentId: string): Promise<{ blobIds: string[] }> {
  const versions = await all<{ blob_id: string }>("SELECT blob_id FROM document_versions WHERE document_id = ?", documentId);
  const pages = await all<{ image_blob_id: string | null }>(
    "SELECT p.image_blob_id FROM pages p JOIN document_versions v ON v.id = p.document_version_id WHERE v.document_id = ? AND p.image_blob_id IS NOT NULL",
    documentId,
  );
  await run("DELETE FROM documents WHERE id = ?", documentId);
  return { blobIds: [...versions.map((v) => v.blob_id), ...pages.map((p) => p.image_blob_id!).filter(Boolean)] };
}

export async function runRetention(): Promise<RetentionReport[]> {
  const orgs = await all<{ id: string }>("SELECT id FROM orgs");
  const reports: RetentionReport[] = [];
  const now = nowIso();

  for (const org of orgs) {
    const setting = await one<{ value_json: string }>("SELECT value_json FROM org_settings WHERE org_id = ? AND key = 'retention'", org.id);
    const retentionDays = safeJsonParse<{ retentionDays?: number }>(setting?.value_json ?? null, {}).retentionDays ?? 365;
    const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();

    const documents = await all<{ id: string }>(
      "SELECT id FROM documents WHERE org_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?",
      org.id, cutoff,
    );
    let released = 0;
    await withTransaction(async () => {
      for (const doc of documents) {
        const { blobIds } = await purgeDocument(doc.id);
        for (const blobId of blobIds) {
          await releaseBlob(blobId);
          released += 1;
        }
        await recordAudit({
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
    const sessions = (await run("DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?", now, idleCutoff)).changes;
    await run("DELETE FROM login_attempts WHERE updated_at < ?", idleCutoff);
    await run("DELETE FROM rate_limits WHERE updated_at < ?", new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString());
    const idempotency = (await run("DELETE FROM idempotency_keys WHERE created_at < ?", new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString())).changes;
    const metrics = (await run("DELETE FROM metric_events WHERE created_at < ?", new Date(Date.now() - 180 * 24 * 3600 * 1000).toISOString())).changes;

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

  const expiredTokenCutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  await run("DELETE FROM password_reset_tokens WHERE expires_at < ?", expiredTokenCutoff);
  await run("DELETE FROM email_verification_tokens WHERE expires_at < ?", expiredTokenCutoff);

  // Reclaim abandoned unverified signups after 7 days so squatted emails do not block registration.
  const staleUnverifiedCutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const staleUnverifiedOrgs = await all<{ id: string }>(
    `SELECT o.id FROM orgs o
     JOIN users u ON u.org_id = o.id AND u.role = 'owner' AND u.email_verified_at IS NULL
     WHERE o.created_at < ?
       AND (SELECT COUNT(*) FROM users u2 WHERE u2.org_id = o.id) = 1
       AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.org_id = o.id)`,
    staleUnverifiedCutoff,
  );
  for (const org of staleUnverifiedOrgs) {
    await run("DELETE FROM orgs WHERE id = ?", org.id);
  }

  // Remove content-addressed blobs with no remaining references (e.g. after cascade deletes).
  let orphanBlobsRemoved = 0;
  const orphans = await all<{ id: string; sha256: string }>("SELECT id, sha256 FROM blobs WHERE ref_count <= 0");
  for (const orphan of orphans) {
    await releaseBlob(orphan.id);
    orphanBlobsRemoved += 1;
  }
  for (const report of reports) report.orphanBlobsRemoved = orphanBlobsRemoved;

  if (reports.some((r) => r.purgedDocuments > 0)) {
    for (const r of reports) {
      if (r.purgedDocuments > 0) {
        await recordAudit({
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

export async function storageFootprint(): Promise<{ dataDir: string; dbBytes: number; blobBytes: number; blobCount: number; pageImages: number }> {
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
  const pageImages = (await one<{ c: number }>("SELECT COUNT(*) c FROM pages WHERE image_blob_id IS NOT NULL"))?.c ?? 0;
  return { dataDir: config.dataDir, dbBytes, blobBytes, blobCount, pageImages };
}
