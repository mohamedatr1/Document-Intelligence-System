import { sendTransactionalEmail } from "./mailer";
import { escapeHtml, passwordResetTtlMinutes } from "../auth/account";

export function publicAppOrigin(request: Request, configuredOrigins: readonly string[]): string {
  const configured = configuredOrigins[0];
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.NODE_ENV === "production") {
    throw new Error("DOC_INTEL_PUBLIC_ORIGIN must be configured before sending account emails");
  }
  return new URL(request.url).origin.replace(/\/$/, "");
}

function layout(name: string, intro: string, ctaLabel: string, url: string, note: string): { text: string; html: string } {
  const safeName = escapeHtml(name || "there");
  const safeUrl = escapeHtml(url);
  const text = [
    `Hi ${name || "there"},`,
    "",
    intro,
    "",
    url,
    "",
    note,
  ].join("\n");
  const html = `<!doctype html>
<html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;line-height:1.5">
  <p>Hi ${safeName},</p>
  <p>${escapeHtml(intro)}</p>
  <p><a href="${safeUrl}" style="display:inline-block;padding:10px 16px;background:#111827;color:#ffffff;text-decoration:none;border-radius:6px">${escapeHtml(ctaLabel)}</a></p>
  <p style="font-size:12px;color:#6b7280;word-break:break-all">${safeUrl}</p>
  <p>${escapeHtml(note)}</p>
</body></html>`;
  return { text, html };
}

export async function sendPasswordResetEmail(params: {
  to: string;
  name: string;
  token: string;
  origin: string;
}): Promise<void> {
  const link = `${params.origin.replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(params.token)}`;
  const content = layout(
    params.name,
    "We received a request to reset your Document Intelligence password.",
    "Reset password",
    link,
    `This link expires in ${passwordResetTtlMinutes} minutes and can be used once. If you did not request this, ignore this email; your password will not change.`,
  );
  await sendTransactionalEmail({ to: params.to, subject: "Reset your Document Intelligence password", ...content });
}

export async function sendEmailVerificationEmail(params: {
  to: string;
  name: string;
  token: string;
  origin: string;
}): Promise<void> {
  const link = `${params.origin.replace(/\/$/, "")}/verify-email?token=${encodeURIComponent(params.token)}`;
  const content = layout(
    params.name,
    "Confirm your email address to activate your Document Intelligence workspace.",
    "Verify email",
    link,
    "This link expires in 24 hours and can be used once. If you did not create this account, ignore this email.",
  );
  await sendTransactionalEmail({ to: params.to, subject: "Verify your Document Intelligence email", ...content });
}
