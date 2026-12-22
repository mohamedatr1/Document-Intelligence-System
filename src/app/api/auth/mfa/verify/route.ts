import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { getSessionUser, verifyMfaForSession } from "@/lib/auth/session";
import { recordAudit } from "@/lib/observability/audit";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (!user) throw errors.unauthorized();
    const ip = clientIp(request) ?? "unknown";
    await rateLimit(`mfa-verify:${user.id}`, 10, 15 * 60_000);
    const body = await readJson<{ code?: string }>(request, 32_000);
    if (!body.code) throw errors.validation("Authenticator or recovery code is required");
    try {
      return json(await verifyMfaForSession(user.sessionId, user.id, user.orgId, body.code));
    } catch (err) {
      await recordAudit({
        orgId: user.orgId,
        actor: { type: "user", id: user.id },
        action: "auth.mfa_verify_failed",
        entityType: "session",
        entityId: user.sessionId,
        metadata: {},
        ip,
      }).catch(() => undefined);
      throw err;
    }
  } catch (err) {
    return errorResponse(err);
  }
}
