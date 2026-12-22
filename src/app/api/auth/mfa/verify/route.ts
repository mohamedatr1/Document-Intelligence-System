import { assertSameOrigin, json, readJson } from "@/lib/http";
import { getSessionUser, verifyMfaForSession } from "@/lib/auth/session";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (!user) throw errors.unauthorized();
    const body = await readJson<{ code?: string }>(request, 32_000);
    if (!body.code) throw errors.validation("Authenticator or recovery code is required");
    return json(await verifyMfaForSession(user.sessionId, user.id, user.orgId, body.code));
  } catch (err) {
    return errorResponse(err);
  }
}
