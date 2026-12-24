import { assertSameOrigin, json, readJson } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { beginTotpEnrollment, confirmTotpEnrollment } from "@/lib/auth/session";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (!user) throw errors.unauthorized();
    if (user.mfaEnabled && !user.mfaVerified) throw errors.forbidden("Verify two-step verification before changing enrollment");
    const body = await readJson<{ action?: string; code?: string }>(request, 32_000);
    if (body.action === "enroll") return json(await beginTotpEnrollment(user));
    if (body.action === "confirm") {
      if (!body.code) throw errors.validation("Authenticator code is required");
      return json(await confirmTotpEnrollment(user, body.code));
    }
    throw errors.validation("action must be enroll or confirm");
  } catch (err) {
    return errorResponse(err);
  }
}
