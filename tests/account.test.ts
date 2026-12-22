import net from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { registerClientProfile, requestPasswordReset } from "@/lib/auth/account";
import { login, requiresMfaEnrollment, skipMfaEnrollment } from "@/lib/auth/session";
import { all, one, run } from "@/lib/db/client";
import { userFor } from "./helpers";
import { POST as registerPOST } from "@/app/api/auth/register/route";
import { POST as forgotPasswordPOST } from "@/app/api/auth/forgot-password/route";
import { POST as resetPasswordPOST } from "@/app/api/auth/reset-password/route";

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
      const user = await one<{ role: string; email: string; must_change_password: number }>(
        "SELECT role, email, must_change_password FROM users WHERE id = ?",
        created.userId,
      );
      expect(user).toEqual({ role: "owner", email, must_change_password: 0 });
      const settings = await one<{ value_json: string }>("SELECT value_json FROM org_settings WHERE org_id = ? AND key = 'retention'", created.orgId);
      expect(settings?.value_json).toContain("retentionDays");

      await expect(registerClientProfile({
        name: "Another Owner",
        email,
        password: PASSWORD,
        orgName: `Other Workspace ${id}`,
      })).rejects.toMatchObject({ status: 409 });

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

  it("allows MFA enrollment to be skipped for the current admin session only", async () => {
    const id = suffix();
    const email = `mfa-${id}@example.invalid`;
    const created = await registerClientProfile({
      name: "MFA Owner",
      email,
      password: PASSWORD,
      orgName: `MFA Workspace ${id}`,
    });
    try {
      const loggedIn = await login(email, PASSWORD, "127.0.0.1", "vitest");
      const account = await one<{ session_id: string }>(
        "SELECT id AS session_id FROM sessions WHERE token_hash IS NOT NULL AND user_id = ? ORDER BY created_at DESC LIMIT 1",
        created.userId,
      );
      const base = await userFor(email);
      const authUser = { ...base, sessionId: account?.session_id ?? "", mfaEnabled: false, mfaVerified: false, mfaEnrollmentSkipped: false };
      expect(requiresMfaEnrollment(authUser, true)).toBe(true);
      await skipMfaEnrollment(authUser, true);
      const session = await one<{ mfa_enrollment_skipped: number; mfa_verified: number }>(
        "SELECT mfa_enrollment_skipped, mfa_verified FROM sessions WHERE id = ?",
        authUser.sessionId,
      );
      expect(session).toEqual({ mfa_enrollment_skipped: 1, mfa_verified: 1 });
      expect(requiresMfaEnrollment({ ...authUser, mfaEnrollmentSkipped: true }, true)).toBe(false);
      await expect(skipMfaEnrollment({ ...authUser, mfaEnabled: true, mfaEnrollmentSkipped: false }, true)).rejects.toMatchObject({ status: 403 });
      await expect(skipMfaEnrollment({ ...authUser, role: "reviewer", mfaEnrollmentSkipped: false }, true)).rejects.toMatchObject({ status: 422 });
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

      const before = await login(email, PASSWORD, "127.0.0.1", "vitest");
      expect(before.userId).toBeTruthy();

      const forgotResponse = await forgotPasswordPOST(new Request("http://localhost:3000/api/auth/forgot-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }));
      expect(forgotResponse.status).toBe(200);
      expect(await forgotResponse.json()).toMatchObject({ ok: true });
      expect(smtp.messages).toHaveLength(1);
      const decoded = decodeQuotedPrintable(smtp.messages[0]);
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
      expect(smtp.messages).toHaveLength(1);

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
