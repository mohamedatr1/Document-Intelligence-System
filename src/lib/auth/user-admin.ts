import { randomBytes } from "node:crypto";
import { one, run, withTransaction } from "../db/client";
import { errors } from "../errors";
import { recordAudit } from "../observability/audit";
import { newId, nowIso, randomToken } from "../util";
import { hashPassword, verifyPassword } from "./password";
import { revokeUserSessions, roleAtLeast, type AuthUser, type Role } from "./session";
import { assertMemberQuota, lockOrgQuota } from "../org-quotas";

const ROLES: Role[] = ["owner", "admin", "reviewer", "viewer"];
const MIN_PASSWORD_LENGTH = 12;

function requireAdmin(user: AuthUser): void {
  if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
}

export function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw errors.validation("A valid email address is required");
  }
  return normalized;
}

export function validateName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 120) throw errors.validation("Name must be between 2 and 120 characters");
  return trimmed;
}

function validateRole(role: string): Role {
  if (!ROLES.includes(role as Role)) throw errors.validation("Invalid role");
  return role as Role;
}

function generateTemporaryPassword(): string {
  return `${randomBytes(9).toString("base64url")}A1!`;
}

export async function validateNewPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw errors.validation(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  return hashPassword(password);
}

async function targetUser(orgId: string, userId: string) {
  const row = await one<{ id: string; org_id: string; email: string; name: string; role: Role; is_active: number }>(
    "SELECT id, org_id, email, name, role, is_active FROM users WHERE id = ? AND org_id = ?",
    userId, orgId,
  );
  if (!row) throw errors.notFound("User not found in this organisation");
  return row;
}

async function activeOwnerCount(orgId: string, excludeUserId?: string): Promise<number> {
  const row = excludeUserId
    ? await one<{ c: number }>("SELECT COUNT(*) c FROM users WHERE org_id=? AND role='owner' AND is_active=1 AND id<>?", orgId, excludeUserId)
    : await one<{ c: number }>("SELECT COUNT(*) c FROM users WHERE org_id=? AND role='owner' AND is_active=1", orgId);
  return row?.c ?? 0;
}

export async function createUser(
  actor: AuthUser,
  input: { email: string; name: string; role: Role; password?: string },
): Promise<{ id: string; email: string; name: string; role: Role; temporaryPassword?: string }> {
  requireAdmin(actor);
  const email = normalizeEmail(input.email);
  const name = validateName(input.name);
  const role = validateRole(input.role);
  if (role === "owner" && actor.role !== "owner") throw errors.forbidden("Only an owner can create another owner");
  const generated = !input.password;
  const password = input.password ?? generateTemporaryPassword();
  const passwordHash = await validateNewPassword(password);

  const existing = await one<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower(?)", email);
  if (existing) throw errors.conflict("A user with this email already exists");

  const id = newId("usr");
  const now = nowIso();
  await withTransaction(async () => {
    await lockOrgQuota(actor.orgId);
    await assertMemberQuota(actor.orgId);
    await run(
      "INSERT INTO users (id, org_id, email, name, password_hash, role, is_active, must_change_password, email_verified_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      id, actor.orgId, email, name, passwordHash, role, 1, 1, now, now,
    );
  });
  await recordAudit({
    orgId: actor.orgId,
    actor: { type: "user", id: actor.id },
    action: "user.created",
    entityType: "user",
    entityId: id,
    metadata: { email, role, generatedPassword: generated },
  });
  return { id, email, name, role, ...(generated ? { temporaryPassword: password } : {}) };
}

export async function setUserActive(actor: AuthUser, userId: string, active: boolean): Promise<{ id: string; isActive: boolean }> {
  requireAdmin(actor);
  const target = await targetUser(actor.orgId, userId);
  if (target.role === "owner" && actor.role !== "owner") {
    throw errors.forbidden("Only an owner can enable or disable an owner account");
  }
  if (!active && target.id === actor.id) throw errors.validation("You cannot disable your own account");
  if (!active && target.role === "owner" && target.is_active === 1 && (await activeOwnerCount(actor.orgId, target.id)) === 0) {
    throw errors.validation("At least one active owner must remain");
  }
  await run("UPDATE users SET is_active=? WHERE id=? AND org_id=?", active ? 1 : 0, target.id, actor.orgId);
  if (!active) await revokeUserSessions(target.id);
  await recordAudit({
    orgId: actor.orgId,
    actor: { type: "user", id: actor.id },
    action: active ? "user.enabled" : "user.disabled",
    entityType: "user",
    entityId: target.id,
    metadata: { email: target.email },
  });
  return { id: target.id, isActive: active };
}

export async function setUserRole(actor: AuthUser, userId: string, roleInput: Role): Promise<{ id: string; role: Role }> {
  requireAdmin(actor);
  const role = validateRole(roleInput);
  const target = await targetUser(actor.orgId, userId);
  if ((target.role === "owner" || role === "owner") && actor.role !== "owner") {
    throw errors.forbidden("Only an owner can grant or change the owner role");
  }
  if (target.id === actor.id && role !== "owner") {
    throw errors.validation("Owners cannot demote their own account");
  }
  if (target.role === "owner" && role !== "owner" && target.is_active === 1 && (await activeOwnerCount(actor.orgId, target.id)) === 0) {
    throw errors.validation("At least one active owner must remain");
  }
  await run("UPDATE users SET role=? WHERE id=? AND org_id=?", role, target.id, actor.orgId);
  await recordAudit({
    orgId: actor.orgId,
    actor: { type: "user", id: actor.id },
    action: "user.role_changed",
    entityType: "user",
    entityId: target.id,
    metadata: { email: target.email, fromRole: target.role, toRole: role },
  });
  return { id: target.id, role };
}

export async function resetUserPassword(
  actor: AuthUser,
  userId: string,
  suppliedPassword?: string,
): Promise<{ id: string; temporaryPassword?: string }> {
  requireAdmin(actor);
  const target = await targetUser(actor.orgId, userId);
  if (target.role === "owner" && actor.role !== "owner") {
    throw errors.forbidden("Only an owner can reset an owner's password");
  }
  const generated = !suppliedPassword;
  const password = suppliedPassword ?? generateTemporaryPassword();
  const passwordHash = await validateNewPassword(password);

  const now = nowIso();
  await withTransaction(async () => {
    await run("UPDATE users SET password_hash=?, must_change_password=1 WHERE id=? AND org_id=?", passwordHash, target.id, actor.orgId);
    await run("UPDATE password_reset_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL", now, target.id);
  });
  await revokeUserSessions(target.id);
  await recordAudit({
    orgId: actor.orgId,
    actor: { type: "user", id: actor.id },
    action: "user.password_reset",
    entityType: "user",
    entityId: target.id,
    metadata: { email: target.email, generatedPassword: generated },
  });
  return { id: target.id, ...(generated ? { temporaryPassword: password } : {}) };
}

export async function changeOwnPassword(actor: AuthUser, currentPassword: string, newPassword: string): Promise<{ ok: true }> {
  const row = await one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ? AND org_id = ?", actor.id, actor.orgId);
  if (!row) throw errors.notFound("User not found");
  if (!(await verifyPassword(currentPassword, row.password_hash))) {
    throw errors.validation("Current password is incorrect");
  }
  if (newPassword === currentPassword) throw errors.validation("New password must be different from the current password");
  const passwordHash = await validateNewPassword(newPassword);
  await withTransaction(async () => {
    await run("UPDATE users SET password_hash=?, must_change_password=0 WHERE id=? AND org_id=?", passwordHash, actor.id, actor.orgId);
    await run("UPDATE password_reset_tokens SET used_at=? WHERE user_id=? AND used_at IS NULL", nowIso(), actor.id);
  });
  await revokeUserSessions(actor.id, actor.sessionId);
  await recordAudit({
    orgId: actor.orgId,
    actor: { type: "user", id: actor.id },
    action: "user.password_changed",
    entityType: "user",
    entityId: actor.id,
    metadata: {},
  });
  return { ok: true };
}

export function generateSetupPassword(): string {
  return generateTemporaryPassword();
}

export function temporaryPasswordToken(): string {
  return randomToken(18);
}
