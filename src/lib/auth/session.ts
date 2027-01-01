import { cookies } from "next/headers";
import { config } from "../config";
import { all, one, run, withTransaction } from "../db/client";
import { errors } from "../errors";
import { isoPlusMs, newId, nowIso, randomToken, sha256Hex } from "../util";
import { verifyPassword } from "./password";
import { consumeRecoveryCode, generateRecoveryCodes, generateTotpSecret, hashRecoveryCodes, otpauthUrl, totpCode, verifyTotp } from "./totp";
import { decryptBytes, encryptBytes } from "../security/encryption";
import { recordAudit } from "../observability/audit";

export const SESSION_COOKIE = "__Host-di_session";

export type Role = "owner" | "admin" | "reviewer" | "viewer";

export type AuthUser = {
  id: string;
  orgId: string;
  orgName: string;
  orgSlug: string;
  email: string;
  name: string;
  role: Role;
  sessionId: string;
  mustChangePassword: boolean;
  mfaVerified: boolean;
  mfaEnabled: boolean;
  mfaEnrollmentSkipped: boolean;
  mfaSkipActive: boolean;
  /** True once the one-time setup deferral has been consumed, even after it expires. */
  mfaSkipUsed?: boolean;
};

type SessionRow = {
  session_id: string;
  user_id: string;
  org_id: string;
  email: string;
  name: string;
  role: Role;
  org_name: string;
  org_slug: string;
  expires_at: string;
  last_seen_at: string;
  mfa_verified: number;
  mfa_enrollment_skipped: number;
  totp_confirmed_at: string | null;
  mfa_skip_expires_at: string | null;
  is_active: number;
  must_change_password: number;
};

const ROLE_RANK: Record<Role, number> = { viewer: 1, reviewer: 2, admin: 3, owner: 4 };

export function roleAtLeast(role: Role, minimum: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function adminMfaEnforced(role: Role, enforced: boolean = config.security.mfaRequiredForAdmins): boolean {
  return enforced && (role === "owner" || role === "admin");
}

export function requiresMfaEnrollment(
  user: Pick<AuthUser, "role" | "mfaEnabled"> & { mfaEnrollmentSkipped?: boolean; mfaSkipActive?: boolean },
  enforced: boolean = config.security.mfaRequiredForAdmins,
): boolean {
  return adminMfaEnforced(user.role, enforced) && !user.mfaEnabled && !user.mfaSkipActive;
}

export async function createSession(userId: string, orgId: string, ip?: string, userAgent?: string, mfaVerified = true): Promise<{ token: string; expiresAt: string }> {
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const now = nowIso();
  const expiresAt = isoPlusMs(config.sessionTtlHours * 3600_000);
  await run(
    `INSERT INTO sessions (id, user_id, org_id, token_hash, created_at, expires_at, last_seen_at, mfa_verified, ip, user_agent)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    newId("ses"), userId, orgId, tokenHash, now, expiresAt, now, mfaVerified ? 1 : 0, ip ?? null, userAgent ?? null,
  );
  return { token, expiresAt };
}

const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILURES = 8;

function loginKey(email: string, ip?: string | null): { email: string; ip: string } {
  return {
    email: email.trim().toLowerCase().slice(0, 254),
    ip: (ip ?? "unknown").trim().slice(0, 64) || "unknown",
  };
}

async function recordLoginFailure(email: string, ip?: string | null): Promise<void> {
  const key = loginKey(email, ip);
  const now = new Date();
  const nowIsoValue = now.toISOString();
  const windowStart = new Date(Math.floor(now.getTime() / LOGIN_WINDOW_MS) * LOGIN_WINDOW_MS).toISOString();
  const lockedUntil = new Date(now.getTime() + LOGIN_WINDOW_MS).toISOString();
  await run(
    `INSERT INTO login_attempts (email, ip, failed_count, window_started_at, locked_until, updated_at)
     VALUES (?,?,1,?,NULL,?)
     ON CONFLICT(email, ip) DO UPDATE SET
       locked_until = CASE
         WHEN login_attempts.window_started_at <> EXCLUDED.window_started_at THEN NULL
         WHEN login_attempts.failed_count + 1 >= ? THEN ?
         ELSE login_attempts.locked_until
       END,
       failed_count = CASE WHEN login_attempts.window_started_at = EXCLUDED.window_started_at THEN login_attempts.failed_count + 1 ELSE 1 END,
       window_started_at = EXCLUDED.window_started_at,
       updated_at = EXCLUDED.updated_at`,
    key.email, key.ip, windowStart, nowIsoValue, LOGIN_MAX_FAILURES, lockedUntil,
  );
}

export async function login(email: string, password: string, ip?: string, userAgent?: string) {
  const normalizedEmail = email.trim().toLowerCase().slice(0, 254);
  const key = loginKey(normalizedEmail, ip);
  const attempt = await one<{ locked_until: string | null }>(
    "SELECT locked_until FROM login_attempts WHERE email = ? AND ip = ?",
    key.email, key.ip,
  );
  if (attempt?.locked_until && new Date(attempt.locked_until).getTime() > Date.now()) {
    throw errors.rateLimited("Too many failed sign-in attempts. Try again later.");
  }
  const row = await one<{ id: string; org_id: string; password_hash: string; is_active: number; role: Role; totp_confirmed_at: string | null; email_verified_at: string | null; mfa_skip_expires_at: string | null }>(
    "SELECT id, org_id, password_hash, is_active, role, totp_confirmed_at, email_verified_at, mfa_skip_expires_at FROM users WHERE lower(email) = lower(?)",
    normalizedEmail,
  );
  // Always run a hash comparison to reduce user enumeration timing signal.
  const stored = row?.password_hash ?? "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";
  const ok = await verifyPassword(password, stored);
  if (!row || !ok || row.is_active !== 1) {
    await recordLoginFailure(normalizedEmail, ip);
    throw errors.unauthorized("Invalid email or password");
  }
  await run("DELETE FROM login_attempts WHERE email = ? AND ip = ?", key.email, key.ip);
  if (!row.email_verified_at) {
    throw errors.forbidden("Please verify your email address before signing in. Request a new verification email from the sign-in page.");
  }
  const skipActive = Boolean(row.mfa_skip_expires_at && new Date(row.mfa_skip_expires_at).getTime() > Date.now());
  const mfaRequired = Boolean(row.totp_confirmed_at) || (adminMfaEnforced(row.role) && !skipActive);
  const session = await createSession(row.id, row.org_id, ip, userAgent, !mfaRequired);
  return { ...session, mfaRequired, userId: row.id };
}

function decodeTotpSecret(stored: string | null): string | null {
  if (!stored) return null;
  const secret = config.security.encryptionKey;
  if (!secret) return stored;
  try {
    return decryptBytes(Buffer.from(stored, "utf8"), secret).toString("utf8");
  } catch {
    return stored;
  }
}

export async function beginTotpEnrollment(user: AuthUser): Promise<{ secret: string; otpauthUrl: string; recoveryCodes: string[] }> {
  if (user.mfaEnabled && !user.mfaVerified) {
    throw errors.forbidden("Verify two-step verification before changing enrollment");
  }
  const secret = generateTotpSecret();
  const codes = generateRecoveryCodes(8);
  const storedSecret = config.security.encryptionKey
    ? encryptBytes(Buffer.from(secret, "utf8"), config.security.encryptionKey).toString("utf8")
    : secret;
  await run(
    "UPDATE users SET totp_secret_encrypted=?, recovery_codes_hash=? WHERE id=? AND org_id=?",
    storedSecret, hashRecoveryCodes(codes), user.id, user.orgId,
  );
  return { secret, otpauthUrl: otpauthUrl(user.email, "Document Intelligence", secret), recoveryCodes: codes };
}

export async function confirmTotpEnrollment(user: AuthUser, code: string): Promise<{ ok: true; recoveryCodes: string[] }> {
  if (user.mfaEnabled && !user.mfaVerified) {
    throw errors.forbidden("Verify two-step verification before changing enrollment");
  }
  const row = await one<{ totp_secret_encrypted: string | null; recovery_codes_hash: string | null }>(
    "SELECT totp_secret_encrypted, recovery_codes_hash FROM users WHERE id=? AND org_id=?",
    user.id, user.orgId,
  );
  const secret = decodeTotpSecret(row?.totp_secret_encrypted ?? null);
  if (!secret || !verifyTotp(secret, code)) throw errors.validation("Invalid authenticator code");
  const codes = generateRecoveryCodes(8);
  await run(
    "UPDATE users SET totp_confirmed_at=?, recovery_codes_hash=?, mfa_skip_expires_at=NULL WHERE id=? AND org_id=?",
    nowIso(), hashRecoveryCodes(codes), user.id, user.orgId,
  );
  await run("UPDATE sessions SET mfa_verified=1 WHERE id=?", user.sessionId);
  return { ok: true, recoveryCodes: codes };
}

export async function skipMfaEnrollment(
  user: AuthUser,
  opts: { enforced?: boolean; allowSkip?: boolean; skipHours?: number } = {},
): Promise<{ ok: true; expiresAt: string }> {
  const enforced = opts.enforced ?? config.security.mfaRequiredForAdmins;
  const allowSkip = opts.allowSkip ?? config.security.allowMfaSkip;
  const skipHours = Math.min(168, Math.max(1, opts.skipHours ?? config.security.mfaSkipHours));
  if (user.mustChangePassword) throw errors.validation("Change your temporary password before continuing");
  if (!allowSkip) throw errors.forbidden("Skipping two-step verification is disabled");
  if (user.mfaEnabled) throw errors.forbidden("Two-step verification is already enabled for this account");
  if (!adminMfaEnforced(user.role, enforced)) {
    throw errors.validation("Two-step verification setup is not required for this account");
  }
  const existing = await one<{ mfa_skip_expires_at: string | null }>(
    "SELECT mfa_skip_expires_at FROM users WHERE id = ? AND org_id = ?",
    user.id, user.orgId,
  );
  if (existing?.mfa_skip_expires_at) {
    if (user.mfaEnrollmentSkipped && user.mfaSkipActive) {
      return { ok: true, expiresAt: existing.mfa_skip_expires_at };
    }
    throw errors.forbidden("The MFA setup deferral has already been used. Enroll an authenticator to continue.");
  }
  const expiresAt = isoPlusMs(skipHours * 3600_000);
  await withTransaction(async () => {
    await run(
      "UPDATE sessions SET mfa_enrollment_skipped = 1, mfa_verified = 1 WHERE id = ? AND user_id = ?",
      user.sessionId, user.id,
    );
    await run(
      "UPDATE users SET mfa_skip_expires_at = ?, totp_secret_encrypted = NULL, recovery_codes_hash = NULL WHERE id = ? AND org_id = ? AND totp_confirmed_at IS NULL",
      expiresAt, user.id, user.orgId,
    );
  });
  await recordAudit({
    orgId: user.orgId,
    actor: { type: "user", id: user.id },
    action: "auth.mfa_enrollment_skipped",
    entityType: "session",
    entityId: user.sessionId,
    metadata: { role: user.role, scope: "time-limited", expiresAt },
  });
  return { ok: true, expiresAt };
}

export async function verifyMfaForSession(sessionId: string, userId: string, orgId: string, code: string): Promise<{ ok: true }> {
  const row = await one<{ totp_secret_encrypted: string | null; recovery_codes_hash: string | null; totp_confirmed_at: string | null }>(
    "SELECT totp_secret_encrypted, recovery_codes_hash, totp_confirmed_at FROM users WHERE id=? AND org_id=?",
    userId, orgId,
  );
  if (!row) throw errors.notFound("User not found");
  const secret = decodeTotpSecret(row.totp_secret_encrypted);
  if (row.totp_confirmed_at && secret && verifyTotp(secret, code)) {
    await run("UPDATE sessions SET mfa_verified=1 WHERE id=?", sessionId);
    return { ok: true };
  }
  // Recovery codes are single-use: confirm by per-code hash, then rotate the stored set.
  const recovery = consumeRecoveryCode(code, row.recovery_codes_hash);
  if (recovery.matched) {
    await run("UPDATE users SET recovery_codes_hash=? WHERE id=? AND org_id=?", recovery.remaining, userId, orgId);
    await run("UPDATE sessions SET mfa_verified=1 WHERE id=?", sessionId);
    return { ok: true };
  }
  throw errors.validation("Invalid authenticator or recovery code");
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  // __Host- requires Secure, Path=/ and no Domain. Only use it on HTTPS;
  // local HTTP development keeps the plain name so the cookie is accepted.
  const secure = config.security.cookieSecure;
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export function sessionCookieName(): string {
  return config.security.cookieSecure ? SESSION_COOKIE : "di_session";
}

export async function getSessionUser(): Promise<AuthUser | null> {
  const store = await cookies();
  const token = store.get(sessionCookieName())?.value
    ?? (config.security.cookieSecure ? undefined : (store.get(SESSION_COOKIE)?.value ?? store.get("di_session")?.value));
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const row = await one<SessionRow>(
    `SELECT s.id AS session_id, s.user_id, s.org_id, s.expires_at, s.last_seen_at, s.mfa_verified, s.mfa_enrollment_skipped,
            u.email, u.name, u.role, u.is_active, u.must_change_password, u.totp_confirmed_at, u.mfa_skip_expires_at,
            o.name AS org_name, o.slug AS org_slug
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN orgs o ON o.id = s.org_id
     WHERE s.token_hash = ?`,
    tokenHash,
  );
  if (!row) return null;
  const nowMs = Date.now();
  const idleExpired = nowMs - new Date(row.last_seen_at).getTime() > config.sessionIdleMinutes * 60_000;
  if (new Date(row.expires_at).getTime() < nowMs || row.is_active !== 1 || idleExpired) {
    await run("DELETE FROM sessions WHERE id = ?", row.session_id);
    return null;
  }
  // Touch at most once per minute to avoid write amplification on every request.
  if (nowMs - new Date(row.last_seen_at).getTime() > 60_000) {
    await run("UPDATE sessions SET last_seen_at = ? WHERE id = ?", nowIso(), row.session_id);
  }
  return {
    id: row.user_id,
    orgId: row.org_id,
    orgName: row.org_name,
    orgSlug: row.org_slug,
    email: row.email,
    name: row.name,
    role: row.role,
    sessionId: row.session_id,
    mustChangePassword: row.must_change_password === 1,
    mfaVerified: row.mfa_verified === 1,
    mfaEnabled: Boolean(row.totp_confirmed_at),
    mfaEnrollmentSkipped: row.mfa_enrollment_skipped === 1,
    mfaSkipActive: Boolean(row.mfa_skip_expires_at && new Date(row.mfa_skip_expires_at).getTime() > nowMs),
    mfaSkipUsed: Boolean(row.mfa_skip_expires_at),
  };
}

export async function requireUser(): Promise<AuthUser> {
  const user = await getSessionUser();
  if (!user) throw errors.unauthorized();
  return user;
}

/** MFA gate for API routes: sessions that still need MFA may only verify MFA or change password. */
export function assertMfaSatisfied(user: AuthUser, opts: { allowMfaPending?: boolean } = {}): AuthUser {
  if (opts.allowMfaPending) return user;
  if (requiresMfaEnrollment(user)) throw errors.forbidden("MFA enrollment required");
  if (user.mfaEnabled && !user.mfaVerified) throw errors.forbidden("MFA verification required");
  return user;
}

export async function requireMfaUser(): Promise<AuthUser> {
  return assertMfaSatisfied(await requireUser());
}

export async function requireRole(minimum: Role): Promise<AuthUser> {
  const user = await requireUser();
  if (!roleAtLeast(user.role, minimum)) throw errors.forbidden(`Requires ${minimum} role`);
  return user;
}

export async function destroySession(sessionId: string): Promise<void> {
  await run("DELETE FROM sessions WHERE id = ?", sessionId);
}

export async function purgeExpiredSessions(): Promise<number> {
  const now = nowIso();
  const idleCutoff = new Date(Date.now() - config.sessionIdleMinutes * 60_000).toISOString();
  const sessions = (await run("DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?", now, idleCutoff)).changes;
  await run("DELETE FROM login_attempts WHERE updated_at < ?", new Date(Date.now() - 24 * 3600_000).toISOString());
  return sessions;
}

export async function revokeUserSessions(userId: string, exceptSessionId?: string): Promise<number> {
  if (exceptSessionId) {
    return (await run("DELETE FROM sessions WHERE user_id = ? AND id <> ?", userId, exceptSessionId)).changes;
  }
  return (await run("DELETE FROM sessions WHERE user_id = ?", userId)).changes;
}

export type ApiKeyPrincipal = { orgId: string; keyId: string; name: string; scopes: string[]; createdBy?: string | null };

export function apiKeyHasScope(principal: ApiKeyPrincipal, scope: string): boolean {
  return principal.scopes.includes(scope);
}

export function requireApiScope(principal: ApiKeyPrincipal, scope: string): void {
  if (!apiKeyHasScope(principal, scope)) throw errors.forbidden(`API key requires the "${scope}" scope`);
}

export async function requireApiKey(request: Request): Promise<ApiKeyPrincipal> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) throw errors.unauthorized("Missing bearer API key");
  const hash = sha256Hex(match[1]);
  const row = await one<{ id: string; org_id: string; name: string; scopes: string | null; expires_at: string | null; created_by: string | null; revoked_at: string | null }>(
    "SELECT id, org_id, name, scopes, expires_at, created_by, revoked_at FROM api_keys WHERE key_hash = ?",
    hash,
  );
  if (!row || row.revoked_at) throw errors.unauthorized("Invalid API key");
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) throw errors.unauthorized("API key expired");
  await run("UPDATE api_keys SET last_used_at = ? WHERE id = ? AND (expires_at IS NULL OR expires_at > ?)", nowIso(), row.id, nowIso());
  const creatorActive = row.created_by
    ? (await one<{ is_active: number }>("SELECT is_active FROM users WHERE id = ?", row.created_by))?.is_active === 1
    : true;
  if (!creatorActive) throw errors.unauthorized("API key owner is disabled");
  const scopes = (row.scopes ?? "ingest,read").split(",").map((s) => s.trim()).filter(Boolean);
  return { orgId: row.org_id, keyId: row.id, name: row.name, scopes, createdBy: row.created_by };
}

export async function listOrgUsers(orgId: string) {
  return all<{ id: string; email: string; name: string; role: Role; is_active: number; must_change_password: number; totp_confirmed_at: string | null; created_at: string }>(
    "SELECT id, email, name, role, is_active, must_change_password, totp_confirmed_at, created_at FROM users WHERE org_id = ? ORDER BY created_at",
    orgId,
  );
}
