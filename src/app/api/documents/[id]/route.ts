import { assertSameOrigin, json, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, assertMfaSatisfied } from "@/lib/auth/session";
import { approveDocument, addDocumentNote, cancelRun, reopenDocument, reprocessDocument, requestChanges, softDeleteDocument } from "@/lib/documents/review-service";

export const runtime = "nodejs";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    const body = await readJson<{ action?: string; note?: string; reason?: string; provider?: string; category?: string; runId?: string }>(request);
    switch (body.action) {
      case "approve":
        return json(await approveDocument({ orgId: user.orgId, user, docId: id, note: body.note }));
      case "request_changes":
        if (!body.note) throw errors.validation("A note is required");
        return json(await requestChanges({ orgId: user.orgId, user, docId: id, note: body.note }));
      case "reject":
        if (!body.note) throw errors.validation("A note is required");
        return json(await requestChanges({ orgId: user.orgId, user, docId: id, note: body.note, action: "reject_document" }));
      case "reprocess":
        return json(await reprocessDocument({ orgId: user.orgId, actor: { id: user.id, type: "user", role: user.role }, docId: id, providerKey: body.provider, category: body.category }));
      case "reopen":
        return json(await reopenDocument({ orgId: user.orgId, user, docId: id, note: body.note }));
      case "note":
        if (!body.note) throw errors.validation("A note is required");
        return json(await addDocumentNote({ orgId: user.orgId, user, docId: id, note: body.note }));
      case "cancel":
        if (!body.runId) throw errors.validation("runId is required");
        return json(await cancelRun(user.orgId, user, body.runId));
      default:
        throw errors.validation("Unknown action");
    }
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    return json(await softDeleteDocument(user.orgId, user, id));
  } catch (err) {
    return errorResponse(err);
  }
}
