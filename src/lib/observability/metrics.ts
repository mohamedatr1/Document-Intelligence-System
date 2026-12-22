import { all, one, run } from "../db/client";
import { newId, nowIso } from "../util";

export async function recordMetric(orgId: string, name: string, value: number, unit = "count", labels?: Record<string, unknown>): Promise<void> {
  await run(
    "INSERT INTO metric_events (id, org_id, name, value, unit, labels_json, created_at) VALUES (?,?,?,?,?,?,?)",
    newId("met"), orgId, name, value, unit, labels ? JSON.stringify(labels) : null, nowIso(),
  );
}

export type QueueStats = {
  pending: number;
  leased: number;
  failed: number;
  dead: number;
  oldestPendingAgeSeconds: number | null;
};

export async function queueStats(orgId?: string): Promise<QueueStats> {
  const scope = orgId ? "AND org_id = ?" : "";
  const params = orgId ? [orgId] : [];
  const counts = await all<{ status: string; c: number }>(
    `SELECT status, COUNT(*) c FROM jobs WHERE status IN ('pending','leased','failed','dead') ${scope} GROUP BY status`,
    ...params,
  );
  const map = new Map(counts.map((c) => [c.status, c.c]));
  const oldest = await one<{ created_at: string }>(
    `SELECT created_at FROM jobs WHERE status='pending' ${scope} ORDER BY created_at LIMIT 1`,
    ...params,
  );
  return {
    pending: map.get("pending") ?? 0,
    leased: map.get("leased") ?? 0,
    failed: map.get("failed") ?? 0,
    dead: map.get("dead") ?? 0,
    oldestPendingAgeSeconds: oldest ? Math.floor((Date.now() - new Date(oldest.created_at).getTime()) / 1000) : null,
  };
}

export async function documentKpis(orgId: string) {
  const byStatus = await all<{ status: string; c: number }>(
    "SELECT status, COUNT(*) c FROM documents WHERE org_id = ? AND deleted_at IS NULL GROUP BY status",
    orgId,
  );
  const status = new Map(byStatus.map((r) => [r.status, r.c]));
  const fields = await one<{ total: number; needs_review: number; approved: number; unsupported: number }>(
    `SELECT COUNT(*) total,
            SUM(CASE WHEN f.status IN ('extracted','needs_review') THEN 1 ELSE 0 END) needs_review,
            SUM(CASE WHEN f.status='approved' THEN 1 ELSE 0 END) approved,
            SUM(CASE WHEN f.evidence_status IN ('unsupported','none') THEN 1 ELSE 0 END) unsupported
     FROM extracted_fields f
     WHERE f.org_id = ?
       AND f.pipeline_run_id = (SELECT pr.id FROM pipeline_runs pr WHERE pr.document_id = f.document_id ORDER BY pr.created_at DESC LIMIT 1)
       AND f.document_id IN (SELECT id FROM documents WHERE org_id = ? AND deleted_at IS NULL)`,
    orgId, orgId,
  );
  const avg = await one<{ avg_ms: number | null }>(
    `SELECT AVG(duration_ms) avg_ms FROM jobs WHERE org_id = ? AND status='done' AND created_at > ?`,
    orgId, new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
  );
  const cost = await one<{ total: number | null }>("SELECT SUM(cost_usd) total FROM extraction_runs WHERE org_id = ?", orgId);
  const openErrors = await one<{ c: number }>(
    `SELECT COUNT(*) c FROM validation_results v
     WHERE v.org_id = ? AND v.passed = 0 AND v.severity = 'error'
       AND v.pipeline_run_id = (SELECT pr.id FROM pipeline_runs pr WHERE pr.document_id = v.document_id ORDER BY pr.created_at DESC LIMIT 1)
       AND v.document_id IN (SELECT id FROM documents WHERE org_id = ? AND deleted_at IS NULL)`,
    orgId, orgId,
  );
  return {
    documents: status.get("uploaded") ?? 0,
    processing: status.get("processing") ?? 0,
    needsReview: status.get("needs_review") ?? 0,
    reviewed: status.get("reviewed") ?? 0,
    approved: status.get("approved") ?? 0,
    failed: status.get("failed") ?? 0,
    totalDocuments: byStatus.reduce((a, b) => a + b.c, 0),
    fields: fields ?? { total: 0, needs_review: 0, approved: 0, unsupported: 0 },
    avgStageMs: avg?.avg_ms ? Math.round(avg.avg_ms) : null,
    extractionCostUsd: cost?.total ?? 0,
    openErrors: openErrors?.c ?? 0,
  };
}

export async function recentStageDurations(orgId: string, limit = 200) {
  return all<{ stage: string; avg_ms: number; max_ms: number; n: number }>(
    `SELECT stage, AVG(duration_ms) avg_ms, MAX(duration_ms) max_ms, COUNT(*) n
     FROM jobs WHERE org_id = ? AND status='done' AND duration_ms IS NOT NULL
     GROUP BY stage ORDER BY n DESC LIMIT ?`,
    orgId, limit,
  );
}

export async function providerFailureCount(orgId: string, hours = 24) {
  const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  return (await one<{ c: number }>(
    "SELECT COUNT(*) c FROM extraction_runs WHERE org_id = ? AND status='failed' AND created_at >= ?",
    orgId, since,
  ))?.c ?? 0;
}
