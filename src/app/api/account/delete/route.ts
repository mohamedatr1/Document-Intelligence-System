import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { assertMfaSatisfied, getSessionUser } from "@/lib/auth/session";
import { deleteOwnAccount } from "@/lib/auth/offboarding";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const ip = clientIp(request) ?? "unknown";
    await rateLimit(`delete-account:${user.id}`, 5, 15 * 60_000);
    const body = await readJson<{ password?: string }>(request, 8_000);
    if (!body.password) throw errors.validation("Password is required");
    await deleteOwnAccount(user, body.password, ip);
    return json({ ok: true, message: "Account deleted." }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
