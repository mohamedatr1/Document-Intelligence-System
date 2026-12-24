import { resetPasswordWithToken } from "@/lib/auth/account";
import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request) ?? "unknown";
    await rateLimit(`reset-password:${ip}`, 20, 15 * 60_000);
    const body = await readJson<{ token?: string; password?: string }>(request, 32_000);
    if (!body.token || !body.password) throw errors.validation("Reset token and new password are required");
    const result = await resetPasswordWithToken(body.token, body.password, ip);
    return json({ ok: true, message: result.ok ? "Password updated. You can sign in now." : "" }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
