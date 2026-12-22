import { assertSameOrigin, json, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { reprocessDocument, softDeleteDocument } from "@/lib/documents/review-service";
import { recordAudit } from "@/lib/observability/audit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const body = await readJson<{ action?: string; ids?: string[]; category?: string; provider?: string }>(request);
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 50) : [];
    if (!ids.length) throw errors.validation("No documents selected");
    if (!body.action) throw errors.validation("An action is required");

    const results: { id: string; ok: boolean; error?: string }[] = [];
    for (const id of ids) {
      try {
        if (body.action === "reprocess") {
          if (!roleAtLeast(user.role, "reviewer")) throw errors.forbidden("Reviewer role required");
          await reprocessDocument({ orgId: user.orgId, actor: { id: user.id, type: "user", role: user.role }, docId: id, category: body.category ?? null, providerKey: body.provider });
          results.push({ id, ok: true });
        } else if (body.action === "delete") {
          await softDeleteDocument(user.orgId, user, id);
          results.push({ id, ok: true });
        } else {
          throw errors.validation("Unsupported bulk action");
        }
      } catch (err) {
        results.push({ id, ok: false, error: err instanceof Error ? err.message : "Failed" });
      }
    }
    await recordAudit({
      orgId: user.orgId,
      actor: { type: "user", id: user.id },
      action: "document.bulk_action",
      entityType: "document",
      entityId: ids[0],
      metadata: { action: body.action, requested: ids.length, succeeded: results.filter((r) => r.ok).length },
    });
    return json({ results });
  } catch (err) {
    return errorResponse(err);
  }
}
