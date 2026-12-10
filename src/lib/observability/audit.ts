import { run } from "../db/client";
import { newId, nowIso, safeJsonParse } from "../util";

export type AuditActor = { type: "user" | "system" | "api_key"; id?: string | null };

export function recordAudit(params: {
  orgId: string;
  actor: AuditActor;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
  ip?: string | null;
  correlationId?: string | null;
}): void {
  run(
    `INSERT INTO audit_events (id, org_id, actor_id, actor_type, action, entity_type, entity_id, metadata_json, ip, correlation_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    newId("aud"),
    params.orgId,
    params.actor.id ?? null,
    params.actor.type,
    params.action,
    params.entityType,
    params.entityId,
    params.metadata ? JSON.stringify(params.metadata) : null,
    params.ip ?? null,
    params.correlationId ?? null,
    nowIso(),
  );
}

export function auditMetadata(row: { metadata_json: string | null }): Record<string, unknown> {
  return safeJsonParse<Record<string, unknown>>(row.metadata_json, {});
}
