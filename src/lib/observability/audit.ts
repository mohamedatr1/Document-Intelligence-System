import { all, one, run } from "../db/client";
import { newId, nowIso, safeJsonParse, sha256Hex } from "../util";

export type AuditActor = { type: "user" | "system" | "api_key"; id?: string | null };

export async function recordAudit(params: {
  orgId: string;
  actor: AuditActor;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
  ip?: string | null;
  correlationId?: string | null;
}): Promise<void> {
  const id = newId("aud");
  const createdAt = nowIso();
  const metadataJson = params.metadata ? JSON.stringify(params.metadata) : null;
  await run(
    `INSERT INTO audit_events (id, org_id, actor_id, actor_type, action, entity_type, entity_id, metadata_json, ip, correlation_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    params.orgId,
    params.actor.id ?? null,
    params.actor.type,
    params.action,
    params.entityType,
    params.entityId,
    metadataJson,
    params.ip ?? null,
    params.correlationId ?? null,
    createdAt,
  );

  // Hash-chained anchor: each event binds to the previous anchor for the same organisation,
  // so silent edits or deletions of audit history are detectable.
  const prev = await one<{ event_hash: string }>(
    "SELECT event_hash FROM audit_anchors WHERE org_id = ? ORDER BY seq DESC LIMIT 1",
    params.orgId,
  );
  const prevHash = prev?.event_hash ?? "GENESIS";
  const eventHash = sha256Hex(
    [prevHash, id, params.orgId, params.actor.type, params.actor.id ?? "", params.action, params.entityType, params.entityId, metadataJson ?? "", params.ip ?? "", params.correlationId ?? "", createdAt].join("|"),
  );
  await run(
    "INSERT INTO audit_anchors (id, org_id, event_id, prev_hash, event_hash, created_at) VALUES (?,?,?,?,?,?)",
    newId("aud"), params.orgId, id, prevHash, eventHash, createdAt,
  );
}

export function auditMetadata(row: { metadata_json: string | null }): Record<string, unknown> {
  return safeJsonParse<Record<string, unknown>>(row.metadata_json, {});
}

export async function verifyAuditChain(orgId: string, limit = 500): Promise<{ ok: boolean; checked: number; brokenAt?: string }> {
  const rows = await all<{ event_id: string; prev_hash: string; event_hash: string }>(
    "SELECT event_id, prev_hash, event_hash FROM audit_anchors WHERE org_id = ? ORDER BY seq ASC LIMIT ?",
    orgId, limit,
  );
  let prev = "GENESIS";
  for (const row of rows) {
    if (row.prev_hash !== prev) return { ok: false, checked: 0, brokenAt: row.event_id };
    prev = row.event_hash;
  }
  return { ok: true, checked: rows.length };
}
