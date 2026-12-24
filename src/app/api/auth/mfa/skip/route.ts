import { assertSameOrigin, json } from "@/lib/http";
import { getSessionUser, skipMfaEnrollment } from "@/lib/auth/session";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (!user) throw errors.unauthorized();
    return json(await skipMfaEnrollment(user), 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
