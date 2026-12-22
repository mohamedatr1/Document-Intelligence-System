import { newId, isoPlusMs, nowIso, randomToken, sha256Hex } from "../util";
import { one, run, withTransaction } from "../db/client";
import { errors } from "../errors";
import { recordAudit } from "../observability/audit";
import { normalizeEmail, validateName, validateNewPassword } from "./user-admin";

const RESET_TOKEN_TTL_MINUTES = 30;
const VERIFY_TOKEN_TTL_MINUTES = 24 * 60;
const DEFAULT_RETENTION = JSON.stringify({ retentionDays: 365, autoDeleteRejected: false });

function slugifyWorkspace(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return base.length >= 2 ? base : "workspace";
}

async function uniqueOrgSlug(name: string): Promise<string> {
  const base = slugifyWorkspace(name);
  let candidate = base;
  for (let attempt = 0; attempt < 12; attempt++) {
    const existing = await one<{ id: string }>("SELECT id FROM orgs WHERE slug = ?", candidate);
    if (!existing) return candidate;
    const suffix = randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5);
    candidate = `${base}-${suffix}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function validateWorkspaceName(value: string): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2 || trimmed.length > 120) {
    throw errors.validation("Workspace or company name must be between 2 and 120 characters");
  }
  return trimmed;
}

export async function registerClientProfile(
  input: { name: string; email: string; password: string; orgName: string },
  ip?: string | null,
): Promise<{ orgId: string; orgSlug: string; userId: string; email: string; verificationToken: string; verificationExpiresAt: string }> {
  const email = normalizeEmail(input.email);
  const name = validateName(input.name);
  const orgName = validateWorkspaceName(input.orgName ?? "");
  const passwordHash = await validateNewPassword(input.password);
  const existing = await one<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower(?)", email);
  if (existing) throw errors.conflict("An account with this email already exists");

  const orgId = newId("org");
  const userId = newId("usr");
  const orgSlug = await uniqueOrgSlug(orgName);
  const createdAt = nowIso();
  const verificationToken = randomToken(32);
  const verificationExpiresAt = isoPlusMs(VERIFY_TOKEN_TTL_MINUTES * 60_000);
  await withTransaction(async () => {
    await run("INSERT INTO orgs (id, name, slug, created_at) VALUES (?,?,?,?)", orgId, orgName, orgSlug, createdAt);
    await run(
      "INSERT INTO users (id, org_id, email, name, password_hash, role, is_active, must_change_password, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      userId, orgId, email, name, passwordHash, "owner", 1, 0, createdAt,
    );
    await run(
      "INSERT INTO org_settings (org_id, key, value_json, updated_at) VALUES (?,?,?,?)",
      orgId, "retention", DEFAULT_RETENTION, createdAt,
    );
    await run(
      "INSERT INTO email_verification_tokens (id, user_id, org_id, token_hash, expires_at, used_at, created_at, requested_ip) VALUES (?,?,?,?,?,NULL,?,?)",
      newId("evt"), userId, orgId, sha256Hex(verificationToken), verificationExpiresAt, createdAt, ip ?? null,
    );
  });
  await recordAudit({
    orgId,
    actor: { type: "user", id: userId },
    action: "auth.profile_created",
    entityType: "user",
    entityId: userId,
    metadata: { email, orgName, orgSlug, role: "owner", emailVerified: false },
    ip: ip ?? null,
  });
  return { orgId, orgSlug, userId, email, verificationToken, verificationExpiresAt };
}

export async function createEmailVerificationToken(
  input: { email: string },
  ip?: string | null,
): Promise<{ token: string; expiresAt: string; user: { id: string; orgId: string; name: string; email: string } } | null> {
  const email = normalizeEmail(input.email);
  const user = await one<{ id: string; org_id: string; name: string; email: string }>(
    "SELECT id, org_id, name, email FROM users WHERE lower(email) = lower(?) AND is_active = 1 AND email_verified_at IS NULL",
    email,
  );
  if (!user) return null;
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const createdAt = nowIso();
  const expiresAt = isoPlusMs(VERIFY_TOKEN_TTL_MINUTES * 60_000);
  await withTransaction(async () => {
    await run("UPDATE email_verification_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", createdAt, user.id);
    await run(
      "INSERT INTO email_verification_tokens (id, user_id, org_id, token_hash, expires_at, used_at, created_at, requested_ip) VALUES (?,?,?,?,?,NULL,?,?)",
      newId("evt"), user.id, user.org_id, tokenHash, expiresAt, createdAt, ip ?? null,
    );
  });
  await recordAudit({
    orgId: user.org_id,
    actor: { type: "system" },
    action: "auth.email_verification_requested",
    entityType: "user",
    entityId: user.id,
    metadata: { email: user.email },
    ip: ip ?? null,
  });
  return { token, expiresAt, user: { id: user.id, orgId: user.org_id, name: user.name, email: user.email } };
}

export async function verifyEmailWithToken(
  token: string,
  ip?: string | null,
): Promise<{ ok: true; userId: string; orgId: string; alreadyVerified: boolean }> {
  if (typeof token !== "string" || token.trim().length < 20 || token.length > 200) {
    throw errors.validation("This verification link is invalid or has expired");
  }
  const tokenHash = sha256Hex(token.trim());
  const now = nowIso();
  const outcome = await withTransaction(async () => {
    const match = await one<{
      id: string; user_id: string; org_id: string; expires_at: string; used_at: string | null; email_verified_at: string | null;
    }>(
      `SELECT t.id, t.user_id, t.org_id, t.expires_at, t.used_at, u.email_verified_at
       FROM email_verification_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND u.is_active = 1`,
      tokenHash,
    );
    if (!match || match.expires_at <= now) throw errors.validation("This verification link is invalid or has expired");
    if (match.email_verified_at) {
      await run("UPDATE email_verification_tokens SET used_at = COALESCE(used_at, ?) WHERE id = ?", now, match.id);
      return { userId: match.user_id, orgId: match.org_id, alreadyVerified: true };
    }
    if (match.used_at) throw errors.validation("This verification link is invalid or has expired");
    await run("UPDATE email_verification_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL", now, match.id);
    await run("UPDATE users SET email_verified_at = ? WHERE id = ? AND org_id = ?", now, match.user_id, match.org_id);
    await run("UPDATE email_verification_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", now, match.user_id);
    return { userId: match.user_id, orgId: match.org_id, alreadyVerified: false };
  });
  if (!outcome.alreadyVerified) {
    await recordAudit({
      orgId: outcome.orgId,
      actor: { type: "user", id: outcome.userId },
      action: "auth.email_verified",
      entityType: "user",
      entityId: outcome.userId,
      metadata: { method: "email-link" },
      ip: ip ?? null,
    });
  }
  return { ok: true, ...outcome };
}

export async function requestPasswordReset(
  input: { email: string },
  ip?: string | null,
): Promise<{ token: string; expiresAt: string; user: { id: string; orgId: string; name: string; email: string } } | null> {
  const email = normalizeEmail(input.email);
  const user = await one<{ id: string; org_id: string; name: string; email: string }>(
    "SELECT id, org_id, name, email FROM users WHERE lower(email) = lower(?) AND is_active = 1",
    email,
  );
  if (!user) return null;

  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const createdAt = nowIso();
  const expiresAt = isoPlusMs(RESET_TOKEN_TTL_MINUTES * 60_000);
  await withTransaction(async () => {
    await run("UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", createdAt, user.id);
    await run(
      "INSERT INTO password_reset_tokens (id, user_id, org_id, token_hash, expires_at, used_at, created_at, requested_ip) VALUES (?,?,?,?,?,NULL,?,?)",
      newId("prt"), user.id, user.org_id, tokenHash, expiresAt, createdAt, ip ?? null,
    );
  });
  await recordAudit({
    orgId: user.org_id,
    actor: { type: "system" },
    action: "auth.password_reset_requested",
    entityType: "user",
    entityId: user.id,
    metadata: { email: user.email },
    ip: ip ?? null,
  });
  return {
    token,
    expiresAt,
    user: { id: user.id, orgId: user.org_id, name: user.name, email: user.email },
  };
}

export async function resetPasswordWithToken(
  token: string,
  newPassword: string,
  ip?: string | null,
): Promise<{ ok: true; userId: string; orgId: string }> {
  if (typeof token !== "string" || token.trim().length < 20 || token.length > 200) {
    throw errors.validation("This password reset link is invalid or has expired");
  }
  const passwordHash = await validateNewPassword(newPassword);
  const tokenHash = sha256Hex(token.trim());
  const now = nowIso();
  const row = await withTransaction(async () => {
    const match = await one<{ id: string; user_id: string; org_id: string }>(
      `SELECT t.id, t.user_id, t.org_id
       FROM password_reset_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.used_at IS NULL AND t.expires_at > ? AND u.is_active = 1`,
      tokenHash, now,
    );
    if (!match) throw errors.validation("This password reset link is invalid or has expired");
    const claimed = await run("UPDATE password_reset_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL", now, match.id);
    if (claimed.changes !== 1) throw errors.validation("This password reset link is invalid or has expired");
    await run("UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL", now, match.user_id);
    await run(
      "UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ? AND org_id = ?",
      passwordHash, match.user_id, match.org_id,
    );
    await run("DELETE FROM sessions WHERE user_id = ?", match.user_id);
    return match;
  });
  await recordAudit({
    orgId: row.org_id,
    actor: { type: "user", id: row.user_id },
    action: "auth.password_reset_completed",
    entityType: "user",
    entityId: row.user_id,
    metadata: { sessionsRevoked: true },
    ip: ip ?? null,
  });
  return { ok: true, userId: row.user_id, orgId: row.org_id };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const passwordResetTtlMinutes = RESET_TOKEN_TTL_MINUTES;
