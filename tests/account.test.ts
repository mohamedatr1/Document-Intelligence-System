import net from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { registerClientProfile, requestPasswordReset } from "@/lib/auth/account";
import { beginTotpEnrollment, login, requiresMfaEnrollment, skipMfaEnrollment } from "@/lib/auth/session";
import { deleteOwnAccount, deleteWorkspace } from "@/lib/auth/offboarding";
import { createUser, resetUserPassword, setUserActive, setUserRole } from "@/lib/auth/user-admin";
import { assertIngestQuota, assertMemberQuota, getOrgUsage } from "@/lib/org-quotas";
import { all, one, run } from "@/lib/db/client";
import { newId } from "@/lib/util";
import { userFor } from "./helpers";
import { POST as registerPOST } from "@/app/api/auth/register/route";
import { POST as forgotPasswordPOST } from "@/app/api/auth/forgot-password/route";
import { POST as resetPasswordPOST } from "@/app/api/auth/reset-password/route";
import { POST as verifyEmailPOST } from "@/app/api/auth/verify-email/route";

const PASSWORD = "Client-Signup-Pass-2026!";
const NEW_PASSWORD = "Client-Reset-Pass-2026!";

function suffix(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function deleteOrg(orgId: string): Promise<void> {
  await run("DELETE FROM orgs WHERE id = ?", orgId);
}

async function cleanRateLimits(): Promise<void> {
  await run(
    "DELETE FROM rate_limits WHERE bucket_key LIKE 'register:%' OR bucket_key LIKE 'forgot-password:%' OR bucket_key LIKE 'reset-password:%'",
  );
}

function decodeQuotedPrintable(raw: string): string {
  return raw
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

async function startSmtpCapture(): Promise<{ port: number; messages: string[]; close: () => Promise<void> }> {
  const messages: string[] = [];
  const server = net.createServer((socket) => {
    socket.write("220 localhost ESMTP\r\n");
    let buffer = "";
    let dataMode = false;
    let current = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (dataMode) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) break;
          current += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          messages.push(current);
          current = "";
          dataMode = false;
          socket.write("250 OK queued\r\n");
          continue;
        }
        const index = buffer.indexOf("\r\n");
        if (index === -1) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) socket.write("250 localhost\r\n");
        else if (upper.startsWith("MAIL FROM") || upper.startsWith("RCPT TO") || upper === "RSET" || upper === "NOOP" || upper === "") socket.write("250 OK\r\n");
        else if (upper === "DATA") {
          dataMode = true;
          current = "";
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 Bye\r\n");
          socket.end();
        } else socket.write("250 OK\r\n");
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    messages,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe("client profile and password lifecycle", () => {
  it("creates an isolated workspace owner and rejects a duplicate email globally", async () => {
    const id = suffix();
    const email = `client-${id}@example.invalid`;
    const created = await registerClientProfile({
      name: "Client Owner",
      email: email.toUpperCase(),
      password: PASSWORD,
      orgName: `Client Workspace ${id}`,
    });
    try {
      expect(created.email).toBe(email);
      expect(created.orgSlug).toMatch(/^client-workspace-/);
      const org = await one<{ name: string; slug: string }>("SELECT name, slug FROM orgs WHERE id = ?", created.orgId);
      expect(org?.name).toBe(`Client Workspace ${id}`);
      const user = await one<{ role: string; email: string; must_change_password: number; email_verified_at: string | null }>(
        "SELECT role, email, must_change_password, email_verified_at FROM users WHERE id = ?",
        created.userId,
      );
      expect(user).toEqual({ role: "owner", email, must_change_password: 0, email_verified_at: null });
      const settings = await one<{ value_json: string }>("SELECT value_json FROM org_settings WHERE org_id = ? AND key = 'retention'", created.orgId);
      expect(settings?.value_json).toContain("retentionDays");

      await expect(registerClientProfile({
        name: "Another Owner",
        email,
        password: PASSWORD,
        orgName: `Other Workspace ${id}`,
      })).rejects.toMatchObject({ status: 409 });

      await expect(login(email, PASSWORD, "127.0.0.1", "vitest")).rejects.toMatchObject({ status: 403 });
      await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), created.userId);
      const loggedIn = await login(email, PASSWORD, "127.0.0.1", "vitest");
      expect(loggedIn.userId).toBe(created.userId);
      const session = await one<{ mfa_enrollment_skipped: number }>(
        "SELECT mfa_enrollment_skipped FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
        created.userId,
      );
      expect(session?.mfa_enrollment_skipped).toBe(0);
    } finally {
      await deleteOrg(created.orgId);
    }
  });

  it("allows a one-time time-limited MFA enrollment skip for admins", async () => {
    const id = suffix();
    const email = `mfa-${id}@example.invalid`;
    const created = await registerClientProfile({
      name: "MFA Owner",
      email,
      password: PASSWORD,
      orgName: `MFA Workspace ${id}`,
    });
    try {
      await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), created.userId);
      const loggedIn = await login(email, PASSWORD, "127.0.0.1", "vitest");
      const account = await one<{ session_id: string; mfa_enrollment_skipped: number }>(
        "SELECT id AS session_id, mfa_enrollment_skipped FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
        created.userId,
      );
      const base = await userFor(email);
      const authUser = { ...base, sessionId: account?.session_id ?? "", mfaEnabled: false, mfaVerified: false, mfaEnrollmentSkipped: false, mfaSkipActive: false };
      expect(requiresMfaEnrollment(authUser, true)).toBe(true);
      await expect(skipMfaEnrollment(authUser, { enforced: true, allowSkip: false })).rejects.toMatchObject({ status: 403 });
      const skipped = await skipMfaEnrollment(authUser, { enforced: true, allowSkip: true, skipHours: 24 });
      expect(skipped.ok).toBe(true);
      const session = await one<{ mfa_enrollment_skipped: number; mfa_verified: number }>(
        "SELECT mfa_enrollment_skipped, mfa_verified FROM sessions WHERE id = ?",
        authUser.sessionId,
      );
      expect(session).toEqual({ mfa_enrollment_skipped: 1, mfa_verified: 1 });
      expect(skipped.expiresAt > new Date().toISOString()).toBe(true);
      const skipWindow = await one<{ mfa_skip_expires_at: string | null }>("SELECT mfa_skip_expires_at FROM users WHERE id = ?", created.userId);
      expect(skipWindow?.mfa_skip_expires_at).toBe(skipped.expiresAt);
      expect(requiresMfaEnrollment({ ...authUser, mfaEnrollmentSkipped: true, mfaSkipActive: true }, true)).toBe(false);
      expect(requiresMfaEnrollment({ ...authUser, mfaEnrollmentSkipped: true, mfaSkipActive: false }, true)).toBe(true);
      await expect(skipMfaEnrollment({ ...authUser, mfaEnabled: true, mfaEnrollmentSkipped: false }, { enforced: true, allowSkip: true })).rejects.toMatchObject({ status: 403 });
      await expect(skipMfaEnrollment({ ...authUser, role: "reviewer", mfaEnrollmentSkipped: false }, { enforced: true, allowSkip: true })).rejects.toMatchObject({ status: 422 });
      await expect(skipMfaEnrollment({ ...authUser, mfaEnrollmentSkipped: false, mfaSkipActive: false }, { enforced: true, allowSkip: true })).rejects.toMatchObject({ status: 403 });
      expect(loggedIn.userId).toBe(created.userId);
    } finally {
      await deleteOrg(created.orgId);
    }
  });

  it("registers a profile, emails a one-time reset link and resets the password", async () => {
    const smtp = await startSmtpCapture();
    const envKeys = ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"] as const;
    const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]])) as Record<string, string | undefined>;
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = String(smtp.port);
    process.env.SMTP_SECURE = "false";
    process.env.SMTP_USER = "";
    process.env.SMTP_PASSWORD = "";
    process.env.EMAIL_FROM = "Document Intelligence <no-reply@mbattari.com>";
    const id = suffix();
    const email = `reset-${id}@example.invalid`;
    let orgId: string | null = null;
    try {
      await cleanRateLimits();
      const registerResponse = await registerPOST(new Request("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Reset Owner", email, password: PASSWORD, orgName: `Reset Workspace ${id}` }),
      }));
      expect(registerResponse.status).toBe(201);
      orgId = (await one<{ org_id: string }>("SELECT org_id FROM users WHERE lower(email) = lower(?)", email))!.org_id;
      expect(smtp.messages).toHaveLength(1);
      const verifyDecoded = decodeQuotedPrintable(smtp.messages[0]);
      const verifyLink = /http:\/\/localhost:3000\/verify-email\?token=([A-Za-z0-9_-]+)/.exec(verifyDecoded);
      expect(verifyLink?.[1]).toBeTruthy();
      await expect(login(email, PASSWORD, "127.0.0.1", "vitest")).rejects.toMatchObject({ status: 403 });
      const verifyResponse = await verifyEmailPOST(new Request("http://localhost:3000/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: verifyLink![1] }),
      }));
      expect(verifyResponse.status).toBe(200);
      const verified = await one<{ email_verified_at: string | null }>("SELECT email_verified_at FROM users WHERE lower(email) = lower(?)", email);
      expect(verified?.email_verified_at).toBeTruthy();

      const before = await login(email, PASSWORD, "127.0.0.1", "vitest");
      expect(before.userId).toBeTruthy();

      const forgotResponse = await forgotPasswordPOST(new Request("http://localhost:3000/api/auth/forgot-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }));
      expect(forgotResponse.status).toBe(200);
      expect(await forgotResponse.json()).toMatchObject({ ok: true });
      expect(smtp.messages).toHaveLength(2);
      const decoded = decodeQuotedPrintable(smtp.messages[1]);
      const link = /http:\/\/localhost:3000\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(decoded);
      expect(link?.[1]).toBeTruthy();
      const token = link![1];
      const stored = await one<{ token_hash: string; used_at: string | null }>("SELECT token_hash, used_at FROM password_reset_tokens WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", before.userId);
      expect(stored?.token_hash).not.toBe(token);
      expect(stored?.used_at).toBeNull();

      const unknownResponse = await forgotPasswordPOST(new Request("http://localhost:3000/api/auth/forgot-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: `missing-${id}@example.invalid` }),
      }));
      expect(unknownResponse.status).toBe(200);
      expect(smtp.messages).toHaveLength(2);

      const resetResponse = await resetPasswordPOST(new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password: NEW_PASSWORD }),
      }));
      expect(resetResponse.status).toBe(200);
      const remainingSessions = await all<{ id: string }>("SELECT id FROM sessions WHERE user_id = ?", before.userId);
      expect(remainingSessions).toHaveLength(0);
      await expect(login(email, PASSWORD, "127.0.0.1", "vitest")).rejects.toMatchObject({ status: 401 });
      const after = await login(email, NEW_PASSWORD, "127.0.0.1", "vitest");
      expect(after.userId).toBe(before.userId);

      const reuseResponse = await resetPasswordPOST(new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password: "Reuse-Password-2026!" }),
      }));
      expect(reuseResponse.status).toBe(422);

      const invalidResponse = await resetPasswordPOST(new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "not-a-valid-token-value-1234567890", password: "Invalid-Token-Pass-2026!" }),
      }));
      expect(invalidResponse.status).toBe(422);
    } finally {
      for (const key of envKeys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      await smtp.close();
      if (orgId) await deleteOrg(orgId);
    }
  });

  it("enforces per-organisation document, storage and member quotas", async () => {
    const id = suffix();
    const email = `quota-${id}@example.invalid`;
    const created = await registerClientProfile({
      name: "Quota Owner",
      email,
      password: PASSWORD,
      orgName: `Quota Workspace ${id}`,
    });
    try {
      await run(
        `INSERT INTO org_settings (org_id, key, value_json, updated_at) VALUES (?,?,?,?)
         ON CONFLICT(org_id, key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
        created.orgId, "quota", JSON.stringify({ maxDocumentsPerMonth: 1, maxStorageBytes: 100, maxMembers: 1 }), new Date().toISOString(),
      );
      const usage = await getOrgUsage(created.orgId);
      expect(usage).toMatchObject({ documentsThisMonth: 0, storageBytes: 0, members: 1 });
      await expect(assertIngestQuota(created.orgId, 50, true)).resolves.toBeUndefined();
      await expect(assertMemberQuota(created.orgId)).rejects.toMatchObject({ status: 403 });
      await run(
        "INSERT INTO documents (id, org_id, title, original_filename, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
        newId("doc"), created.orgId, "quota.pdf", "quota.pdf", "needs_review", created.userId, new Date().toISOString(), new Date().toISOString(),
      );
      await expect(assertIngestQuota(created.orgId, 50, true)).rejects.toMatchObject({ status: 403, code: "quota_exceeded" });
      await expect(assertIngestQuota(created.orgId, 101, false)).rejects.toMatchObject({ status: 403, code: "quota_exceeded" });
      await expect(assertIngestQuota(created.orgId, 50, false)).resolves.toBeUndefined();
    } finally {
      await deleteOrg(created.orgId);
    }
  });

  it("revokes or anonymises offboarded users and deletes a workspace after confirmation", async () => {
    const id = suffix();
    const ownerEmail = `offboard-owner-${id}@example.invalid`;
    const reviewerEmail = `offboard-reviewer-${id}@example.invalid`;
    const created = await registerClientProfile({
      name: "Offboard Owner",
      email: ownerEmail,
      password: PASSWORD,
      orgName: `Offboard Workspace ${id}`,
    });
    try {
      await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), created.userId);
      const ownerAuth = await userFor(ownerEmail);
      await createUser(ownerAuth, { email: reviewerEmail, name: "Offboard Reviewer", role: "reviewer", password: PASSWORD });
      const reviewerAuth = await userFor(reviewerEmail);
      const reviewerLogin = await login(reviewerEmail, PASSWORD, "127.0.0.1", "vitest");
      expect(reviewerLogin.userId).toBe(reviewerAuth.id);
      await expect(deleteOwnAccount(reviewerAuth, "Wrong-Password-2026!")).rejects.toMatchObject({ status: 422 });
      await deleteOwnAccount(reviewerAuth, PASSWORD);
      const anonymised = await one<{ email: string; name: string; is_active: number }>(
        "SELECT email, name, is_active FROM users WHERE id = ?", reviewerAuth.id,
      );
      expect(anonymised).toEqual({ email: `deleted-${reviewerAuth.id}@deleted.invalid`, name: "Deleted user", is_active: 0 });
      expect(await all<{ id: string }>("SELECT id FROM sessions WHERE user_id = ?", reviewerAuth.id)).toHaveLength(0);

      await expect(deleteWorkspace(ownerAuth, { password: "Wrong-Password-2026!", confirmSlug: created.orgSlug })).rejects.toMatchObject({ status: 422 });
      await expect(deleteWorkspace(ownerAuth, { password: PASSWORD, confirmSlug: "wrong-slug" })).rejects.toMatchObject({ status: 422 });
      await deleteWorkspace(ownerAuth, { password: PASSWORD, confirmSlug: created.orgSlug });
      expect(await one<{ id: string }>("SELECT id FROM orgs WHERE id = ?", created.orgId)).toBeUndefined();
      expect(await all<{ id: string }>("SELECT id FROM users WHERE org_id = ?", created.orgId)).toHaveLength(0);
    } finally {
      await deleteOrg(created.orgId);
    }
  });

  it("blocks admin-to-owner escalation and pending-MFA enrollment takeover", async () => {
    const id = suffix();
    const ownerEmail = `sec-owner-${id}@example.invalid`;
    const adminEmail = `sec-admin-${id}@example.invalid`;
    const created = await registerClientProfile({
      name: "Security Owner",
      email: ownerEmail,
      password: PASSWORD,
      orgName: `Security Workspace ${id}`,
    });
    try {
      await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), created.userId);
      const ownerAuth = await userFor(ownerEmail);
      const createdAdmin = await createUser(ownerAuth, { email: adminEmail, name: "Security Admin", role: "admin", password: PASSWORD });
      const adminAuth = await userFor(adminEmail);
      await expect(setUserRole(adminAuth, adminAuth.id, "owner")).rejects.toMatchObject({ status: 403 });
      await expect(createUser(adminAuth, { email: `sec-extra-${id}@example.invalid`, name: "Extra Owner", role: "owner", password: PASSWORD })).rejects.toMatchObject({ status: 403 });
      await expect(setUserActive(adminAuth, ownerAuth.id, false)).rejects.toMatchObject({ status: 403 });
      await expect(resetUserPassword(adminAuth, ownerAuth.id, "New-Owner-Pass-2026!")).rejects.toMatchObject({ status: 403 });
      const pending = { ...adminAuth, sessionId: "pending", mustChangePassword: false, mfaVerified: false, mfaEnabled: true, mfaEnrollmentSkipped: false, mfaSkipActive: false };
      await expect(beginTotpEnrollment(pending)).rejects.toMatchObject({ status: 403 });
    } finally {
      await deleteOrg(created.orgId);
    }
  });

  it("returns no token for an inactive account", async () => {
    const id = suffix();
    const email = `inactive-${id}@example.invalid`;
    const created = await registerClientProfile({
      name: "Inactive Owner",
      email,
      password: PASSWORD,
      orgName: `Inactive Workspace ${id}`,
    });
    try {
      await run("UPDATE users SET is_active = 0 WHERE id = ?", created.userId);
      expect(await requestPasswordReset({ email })).toBeNull();
    } finally {
      await deleteOrg(created.orgId);
    }
  });
});
