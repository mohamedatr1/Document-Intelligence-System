import { assertSameOrigin, json } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { reclaimExpiredLeases } from "@/lib/pipeline/queue";
import { recordAudit } from "@/lib/observability/audit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    const reclaimed = await reclaimExpiredLeases(`manual-${user.id}`);
    await recordAudit({
      orgId: user.orgId,
      actor: { type: "user", id: user.id },
      action: "queue.leases_reclaimed",
      entityType: "job",
      entityId: "queue",
      metadata: { reclaimed },
    });
    return json({ ok: true, reclaimed });
  } catch (err) {
    return errorResponse(err);
  }
}
