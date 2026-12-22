import { assertSameOrigin, clientIp, json, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, assertMfaSatisfied } from "@/lib/auth/session";
import { applyFieldDecision } from "@/lib/documents/review-service";

export const runtime = "nodejs";

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    const body = await readJson<{ action?: string; value?: string; reason?: string }>(request);
    const action = body.action;
    if (action !== "approve" && action !== "reject" && action !== "correct") {
      throw errors.validation("action must be one of approve, reject, correct");
    }
    const result = await applyFieldDecision({
      orgId: user.orgId,
      user,
      fieldId: id,
      action,
      value: body.value,
      reason: body.reason,
    });
    void clientIp(request);
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
