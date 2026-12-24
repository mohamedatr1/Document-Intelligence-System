import nodemailer from "nodemailer";
import { log } from "../observability/logging";

export type TransactionalEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

type MailSettings = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
};

function resolveSettings(): MailSettings {
  const host = (process.env.SMTP_HOST ?? process.env.RESEND_SMTP_HOST ?? "smtp.resend.com").trim();
  const port = Number(process.env.SMTP_PORT ?? process.env.RESEND_SMTP_PORT ?? "465");
  const secureEnv = process.env.SMTP_SECURE;
  const secure = secureEnv === undefined ? port === 465 : secureEnv !== "false";
  const user = process.env.SMTP_USER === undefined
    ? (process.env.RESEND_SMTP_USER ?? "resend")
    : process.env.SMTP_USER.trim();
  const password = process.env.SMTP_PASSWORD === undefined
    ? (process.env.RESEND_API_KEY ?? "")
    : process.env.SMTP_PASSWORD;
  const from = (process.env.EMAIL_FROM ?? "Document Intelligence <no-reply@mbattari.com>").trim();
  return { host, port, secure, user, password, from };
}

export function emailDeliveryConfigured(): boolean {
  const settings = resolveSettings();
  if (!settings.host || !Number.isFinite(settings.port) || settings.port <= 0) return false;
  if (settings.host === "smtp.resend.com") return Boolean(settings.password);
  return true;
}

/**
 * Sends a transactional email through the configured SMTP relay.
 * Production uses Resend SMTP (smtp.resend.com:465, username "resend", API key as password).
 * Tests point SMTP_* at a local capture server.
 */
export async function sendTransactionalEmail(message: TransactionalEmail): Promise<{ messageId: string }> {
  const settings = resolveSettings();
  if (!emailDeliveryConfigured()) {
    throw new Error("Email delivery is not configured (RESEND_API_KEY/SMTP_PASSWORD missing)");
  }
  if (/[\r\n]/.test(message.to) || /[\r\n]/.test(settings.from)) {
    throw new Error("Invalid email header value");
  }
  const transport = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    ...(settings.user && settings.password ? { auth: { user: settings.user, pass: settings.password } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    const info = await transport.sendMail({
      from: settings.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: {
        "X-Auto-Response-Suppress": "All",
        "Auto-Submitted": "auto-generated",
      },
    });
    if (process.env.NODE_ENV !== "test") {
      log.info("email.sent", { messageId: info.messageId ?? null });
    }
    return { messageId: String(info.messageId ?? "") };
  } finally {
    transport.close();
  }
}
