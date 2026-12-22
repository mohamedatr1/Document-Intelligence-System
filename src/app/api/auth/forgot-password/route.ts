import { config } from "@/lib/config";
import { requestPasswordReset } from "@/lib/auth/account";
import { publicAppOrigin, sendPasswordResetEmail } from "@/lib/email/account-emails";
import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";
import { log } from "@/lib/observability/logging";

export const runtime = "nodejs";

const GENERIC_RESPONSE = {
  ok: true,
  message: "If an account exists for that email, a password reset link has been sent.",
};

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request) ?? "unknown";
    await rateLimit(`forgot-password:ip:${ip}`, 20, 15 * 60_000);
    const body = await readJson<{ email?: string }>(request, 8_000);
    if (!body.email || typeof body.email !== "string") throw errors.validation("Email is required");
    const normalized = body.email.trim().toLowerCase().slice(0, 254);
    await rateLimit(`forgot-password:email:${normalized}`, 5, 15 * 60_000);

    const reset = await requestPasswordReset({ email: body.email }, ip);
    if (reset) {
      try {
        await sendPasswordResetEmail({
          to: reset.user.email,
          name: reset.user.name,
          token: reset.token,
          origin: publicAppOrigin(request, config.security.publicOrigins),
        });
      } catch (err) {
        log.error("email.password_reset_failed", {
          errorName: err instanceof Error ? err.name : "UnknownError",
          detail: err instanceof Error ? err.message.slice(0, 300) : "Unknown error",
        });
      }
    }
    return json(GENERIC_RESPONSE, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
