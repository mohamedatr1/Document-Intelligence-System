import { verifyEmailWithToken } from "@/lib/auth/account";
import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request) ?? "unknown";
    await rateLimit(`verify-email:${ip}`, 30, 15 * 60_000);
    const body = await readJson<{ token?: string }>(request, 8_000);
    if (!body.token) throw errors.validation("Verification token is required");
    const result = await verifyEmailWithToken(body.token, ip);
    return json({
      ok: true,
      message: result.alreadyVerified ? "Email was already verified. You can sign in." : "Email verified. You can sign in now.",
    }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
