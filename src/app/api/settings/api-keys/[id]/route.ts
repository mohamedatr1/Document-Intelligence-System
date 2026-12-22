import { assertSameOrigin, json } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { run } from "@/lib/db/client";
import { nowIso } from "@/lib/util";
import { recordAudit } from "@/lib/observability/audit";

export const runtime = "nodejs";

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    const { id } = await ctx.params;
    await run("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND org_id = ? AND revoked_at IS NULL", nowIso(), id, user.orgId);
    await recordAudit({
      orgId: user.orgId,
      actor: { type: "user", id: user.id },
      action: "api_key.revoked",
      entityType: "api_key",
      entityId: id,
    });
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
