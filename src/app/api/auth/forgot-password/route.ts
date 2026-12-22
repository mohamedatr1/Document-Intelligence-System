import { config } from "@/lib/config";
import { requestPasswordReset, escapeHtml, passwordResetTtlMinutes } from "@/lib/auth/account";
import { sendTransactionalEmail } from "@/lib/email/mailer";
import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";
import { log } from "@/lib/observability/logging";

export const runtime = "nodejs";

const GENERIC_RESPONSE = {
  ok: true,
  message: "If an account exists for that email, a password reset link has been sent.",
};

function publicOrigin(request: Request): string {
  return config.security.publicOrigins[0] ?? new URL(request.url).origin;
}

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
      const origin = publicOrigin(request).replace(/\/$/, "");
      const link = `${origin}/reset-password?token=${encodeURIComponent(reset.token)}`;
      const name = escapeHtml(reset.user.name || "there");
      const safeLink = escapeHtml(link);
      const subject = "Reset your Document Intelligence password";
      const text = [
        `Hi ${reset.user.name || "there"},`,
        "",
        "We received a request to reset your Document Intelligence password.",
        `Open this link within ${passwordResetTtlMinutes} minutes to choose a new password:`,
        "",
        link,
        "",
        "If you did not request this, you can ignore this email; your password will not change.",
      ].join("\n");
      const html = `<!doctype html>
<html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;line-height:1.5">
  <p>Hi ${name},</p>
  <p>We received a request to reset your Document Intelligence password.</p>
  <p>Open this link within ${passwordResetTtlMinutes} minutes to choose a new password:</p>
  <p><a href="${safeLink}" style="display:inline-block;padding:10px 16px;background:#111827;color:#ffffff;text-decoration:none;border-radius:6px">Reset password</a></p>
  <p style="font-size:12px;color:#6b7280;word-break:break-all">${safeLink}</p>
  <p>If you did not request this, you can ignore this email; your password will not change.</p>
</body></html>`;
      try {
        await sendTransactionalEmail({ to: reset.user.email, subject, text, html });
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
