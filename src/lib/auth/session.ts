import { cookies } from "next/headers";
import { config } from "../config";
import { all, one, run } from "../db/client";
import { errors } from "../errors";
import { isoPlusMs, newId, nowIso, randomToken, sha256Hex } from "../util";
import { verifyPassword } from "./password";

export const SESSION_COOKIE = "di_session";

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
  is_active: number;
  must_change_password: number;
};

const ROLE_RANK: Record<Role, number> = { viewer: 1, reviewer: 2, admin: 3, owner: 4 };

export function roleAtLeast(role: Role, minimum: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export async function createSession(userId: string, orgId: string, ip?: string, userAgent?: string): Promise<{ token: string; expiresAt: string }> {
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const now = nowIso();
  const expiresAt = isoPlusMs(config.sessionTtlHours * 3600_000);
  run(
    `INSERT INTO sessions (id, user_id, org_id, token_hash, created_at, expires_at, last_seen_at, ip, user_agent)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    newId("ses"), userId, orgId, tokenHash, now, expiresAt, now, ip ?? null, userAgent ?? null,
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

function recordLoginFailure(email: string, ip?: string | null): void {
  const key = loginKey(email, ip);
  const now = new Date();
  const nowIsoValue = now.toISOString();
  const existing = one<{ failed_count: number; window_started_at: string }>(
    "SELECT failed_count, window_started_at FROM login_attempts WHERE email = ? AND ip = ?",
    key.email, key.ip,
  );
  const windowExpired = !existing || now.getTime() - new Date(existing.window_started_at).getTime() >= LOGIN_WINDOW_MS;
  if (windowExpired) {
    run(
      `INSERT INTO login_attempts (email, ip, failed_count, window_started_at, locked_until, updated_at)
       VALUES (?,?,1,?,NULL,?)
       ON CONFLICT(email, ip) DO UPDATE SET failed_count=1, window_started_at=excluded.window_started_at, locked_until=NULL, updated_at=excluded.updated_at`,
      key.email, key.ip, nowIsoValue, nowIsoValue,
    );
    return;
  }
  const failedCount = existing.failed_count + 1;
  const lockedUntil = failedCount >= LOGIN_MAX_FAILURES
    ? new Date(now.getTime() + LOGIN_WINDOW_MS).toISOString()
    : null;
  run(
    "UPDATE login_attempts SET failed_count=?, locked_until=COALESCE(?, locked_until), updated_at=? WHERE email=? AND ip=?",
    failedCount, lockedUntil, nowIsoValue, key.email, key.ip,
  );
}

export async function login(email: string, password: string, ip?: string, userAgent?: string) {
  const normalizedEmail = email.trim().toLowerCase().slice(0, 254);
  const key = loginKey(normalizedEmail, ip);
  const attempt = one<{ locked_until: string | null }>(
    "SELECT locked_until FROM login_attempts WHERE email = ? AND ip = ?",
    key.email, key.ip,
  );
  if (attempt?.locked_until && new Date(attempt.locked_until).getTime() > Date.now()) {
    throw errors.rateLimited("Too many failed sign-in attempts. Try again later.");
  }
  const row = one<{ id: string; org_id: string; password_hash: string; is_active: number }>(
    "SELECT id, org_id, password_hash, is_active FROM users WHERE lower(email) = lower(?)",
    normalizedEmail,
  );
  // Always run a hash comparison to reduce user enumeration timing signal.
  const stored = row?.password_hash ?? "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";
  const ok = await verifyPassword(password, stored);
  if (!row || !ok || row.is_active !== 1) {
    recordLoginFailure(normalizedEmail, ip);
    throw errors.unauthorized("Invalid email or password");
  }
  run("DELETE FROM login_attempts WHERE email = ? AND ip = ?", key.email, key.ip);
  return createSession(row.id, row.org_id, ip, userAgent);
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    // Set DOC_INTEL_COOKIE_SECURE=true when serving over HTTPS. Local production checks run on HTTP.
    secure: config.security.cookieSecure,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export async function getSessionUser(): Promise<AuthUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const row = one<SessionRow>(
    `SELECT s.id AS session_id, s.user_id, s.org_id, s.expires_at, s.last_seen_at, u.email, u.name, u.role, u.is_active,
            u.must_change_password,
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
    run("DELETE FROM sessions WHERE id = ?", row.session_id);
    return null;
  }
  // Touch at most once per minute to avoid write amplification on every request.
  if (nowMs - new Date(row.last_seen_at).getTime() > 60_000) {
    run("UPDATE sessions SET last_seen_at = ? WHERE id = ?", nowIso(), row.session_id);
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
  };
}

export async function requireUser(): Promise<AuthUser> {
  const user = await getSessionUser();
  if (!user) throw errors.unauthorized();
  return user;
}

export async function requireRole(minimum: Role): Promise<AuthUser> {
  const user = await requireUser();
  if (!roleAtLeast(user.role, minimum)) throw errors.forbidden(`Requires ${minimum} role`);
  return user;
}

export function destroySession(sessionId: string): void {
  run("DELETE FROM sessions WHERE id = ?", sessionId);
}

export function purgeExpiredSessions(): number {
  const now = nowIso();
  const idleCutoff = new Date(Date.now() - config.sessionIdleMinutes * 60_000).toISOString();
  const sessions = run("DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?", now, idleCutoff).changes;
  run("DELETE FROM login_attempts WHERE updated_at < ?", new Date(Date.now() - 24 * 3600_000).toISOString());
  return sessions;
}

export function revokeUserSessions(userId: string, exceptSessionId?: string): number {
  if (exceptSessionId) {
    return run("DELETE FROM sessions WHERE user_id = ? AND id <> ?", userId, exceptSessionId).changes;
  }
  return run("DELETE FROM sessions WHERE user_id = ?", userId).changes;
}

export type ApiKeyPrincipal = { orgId: string; keyId: string; name: string; scopes: string[] };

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
  const row = one<{ id: string; org_id: string; name: string; scopes: string | null; revoked_at: string | null }>(
    "SELECT id, org_id, name, scopes, revoked_at FROM api_keys WHERE key_hash = ?",
    hash,
  );
  if (!row || row.revoked_at) throw errors.unauthorized("Invalid API key");
  run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", nowIso(), row.id);
  const scopes = (row.scopes ?? "ingest,read").split(",").map((s) => s.trim()).filter(Boolean);
  return { orgId: row.org_id, keyId: row.id, name: row.name, scopes };
}

export function listOrgUsers(orgId: string) {
  return all<{ id: string; email: string; name: string; role: Role; is_active: number; must_change_password: number; created_at: string }>(
    "SELECT id, email, name, role, is_active, must_change_password, created_at FROM users WHERE org_id = ? ORDER BY created_at",
    orgId,
  );
}
