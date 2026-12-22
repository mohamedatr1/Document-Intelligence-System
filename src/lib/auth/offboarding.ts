import { all, one, run, withTransaction } from "../db/client";
import { errors } from "../errors";
import { recordAudit } from "../observability/audit";
import { log } from "../observability/logging";
import { releaseBlob } from "../storage/blob-store";
import { nowIso, randomToken } from "../util";
import { hashPassword, verifyPassword } from "./password";
import type { AuthUser } from "./session";

async function verifyCurrentPassword(userId: string, orgId: string, password: string): Promise<void> {
  const row = await one<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ? AND org_id = ?", userId, orgId);
  if (!row) throw errors.notFound("User not found");
  if (!(await verifyPassword(password, row.password_hash))) {
    throw errors.validation("Password is incorrect");
  }
}

export async function deleteWorkspace(
  actor: AuthUser,
  input: { password: string; confirmSlug: string },
  ip?: string | null,
): Promise<{ ok: true }> {
  if (actor.role !== "owner") throw errors.forbidden("Only a workspace owner can delete the workspace");
  await verifyCurrentPassword(actor.id, actor.orgId, input.password);
  if (input.confirmSlug.trim().toLowerCase() !== actor.orgSlug.toLowerCase()) {
    throw errors.validation("Type the workspace slug exactly to confirm deletion");
  }
  const blobRefs = await all<{ blob_id: string; refs: number }>(
    `SELECT blob_id, COUNT(*)::int AS refs FROM (
       SELECT v.blob_id AS blob_id FROM document_versions v WHERE v.org_id = ?
       UNION ALL
       SELECT p.image_blob_id AS blob_id FROM pages p
       JOIN document_versions v ON v.id = p.document_version_id
       WHERE v.org_id = ? AND p.image_blob_id IS NOT NULL
     ) refs GROUP BY blob_id`,
    actor.orgId, actor.orgId,
  );
  const counts = await one<{ documents: number; users: number; audit: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM documents WHERE org_id = ?) AS documents,
       (SELECT COUNT(*)::int FROM users WHERE org_id = ?) AS users,
       (SELECT COUNT(*)::int FROM audit_events WHERE org_id = ?) AS audit`,
    actor.orgId, actor.orgId, actor.orgId,
  );
  await withTransaction(async () => {
    await run("DELETE FROM orgs WHERE id = ? AND slug = ?", actor.orgId, actor.orgSlug);
  });
  for (const blob of blobRefs) {
    for (let i = 0; i < blob.refs; i++) {
      await releaseBlob(blob.blob_id);
    }
  }
  log.info("workspace.deleted", {
    orgId: actor.orgId,
    documentsDeleted: counts?.documents ?? 0,
    usersDeleted: counts?.users ?? 0,
    auditEventsDeleted: counts?.audit ?? 0,
    blobsReleased: blobRefs.reduce((sum, blob) => sum + blob.refs, 0),
    selfService: true,
    ip: ip ?? null,
  });
  return { ok: true };
}

export async function deleteOwnAccount(
  actor: AuthUser,
  password: string,
  ip?: string | null,
): Promise<{ ok: true }> {
  await verifyCurrentPassword(actor.id, actor.orgId, password);
  if (actor.role === "owner") {
    const owners = await one<{ c: number }>(
      "SELECT COUNT(*) c FROM users WHERE org_id = ? AND role = 'owner' AND is_active = 1 AND id <> ?",
      actor.orgId, actor.id,
    );
    if (!owners?.c) {
      throw errors.conflict("You are the only active owner. Transfer ownership or delete the workspace instead.");
    }
  }
  const replacementHash = await hashPassword(randomToken(32));
  const tombstoneEmail = `deleted-${actor.id}@deleted.invalid`;
  await withTransaction(async () => {
    await run(
      `UPDATE users
       SET email = ?, name = 'Deleted user', password_hash = ?, is_active = 0, must_change_password = 0,
           email_verified_at = NULL, totp_secret_encrypted = NULL, totp_confirmed_at = NULL,
           recovery_codes_hash = NULL, mfa_skip_expires_at = NULL
       WHERE id = ? AND org_id = ?`,
      tombstoneEmail, replacementHash, actor.id, actor.orgId,
    );
    await run("DELETE FROM sessions WHERE user_id = ?", actor.id);
    await run("DELETE FROM password_reset_tokens WHERE user_id = ?", actor.id);
    await run("DELETE FROM email_verification_tokens WHERE user_id = ?", actor.id);
    await run("UPDATE api_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE org_id = ? AND created_by = ?", nowIso(), actor.orgId, actor.id);
  });
  await recordAudit({
    orgId: actor.orgId,
    actor: { type: "user", id: actor.id },
    action: "user.account_deleted",
    entityType: "user",
    entityId: actor.id,
    metadata: { selfService: true, profileAnonymized: true, sessionsRevoked: true, apiKeysRevoked: true },
    ip: ip ?? null,
  });
  return { ok: true };
}
