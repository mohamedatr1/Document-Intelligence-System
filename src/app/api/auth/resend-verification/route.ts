import { config } from "@/lib/config";
import { createEmailVerificationToken } from "@/lib/auth/account";
import { publicAppOrigin, sendEmailVerificationEmail } from "@/lib/email/account-emails";
import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";
import { log } from "@/lib/observability/logging";

export const runtime = "nodejs";

const GENERIC_RESPONSE = {
  ok: true,
  message: "If an unverified account exists for that email, a new verification link has been sent.",
};

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request) ?? "unknown";
    await rateLimit(`resend-verification:ip:${ip}`, 15, 15 * 60_000);
    const body = await readJson<{ email?: string }>(request, 8_000);
    if (!body.email || typeof body.email !== "string") throw errors.validation("Email is required");
    const normalized = body.email.trim().toLowerCase().slice(0, 254);
    await rateLimit(`resend-verification:email:${normalized}`, 3, 15 * 60_000);
    const verification = await createEmailVerificationToken({ email: body.email }, ip);
    if (verification) {
      try {
        await sendEmailVerificationEmail({
          to: verification.user.email,
          name: verification.user.name,
          token: verification.token,
          origin: publicAppOrigin(request, config.security.publicOrigins),
        });
      } catch (err) {
        log.error("email.verification_failed", {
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
