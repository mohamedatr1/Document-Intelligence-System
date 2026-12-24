import { assertSameOrigin, json, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { run } from "@/lib/db/client";
import { nowIso } from "@/lib/util";
import { recordAudit } from "@/lib/observability/audit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    const body = await readJson<{ retentionDays?: number }>(request);
    const days = Number(body.retentionDays);
    if (!Number.isFinite(days) || days < 30 || days > 3650) throw errors.validation("Retention must be between 30 and 3650 days");
    await run(
      `INSERT INTO org_settings (org_id, key, value_json, updated_at) VALUES (?, 'retention', ?, ?)
       ON CONFLICT(org_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      user.orgId, JSON.stringify({ retentionDays: Math.round(days) }), nowIso(),
    );
    await recordAudit({ orgId: user.orgId, actor: { type: "user", id: user.id }, action: "settings.retention_updated", entityType: "org", entityId: user.orgId, metadata: { days } });
    return json({ ok: true, retentionDays: Math.round(days) });
  } catch (err) {
    return errorResponse(err);
  }
}
