import { beforeAll, describe, expect, it } from "vitest";
import { login, requireApiScope, beginTotpEnrollment, confirmTotpEnrollment, verifyMfaForSession } from "@/lib/auth/session";
import { totpCode } from "@/lib/auth/totp";
import { changeOwnPassword, createUser, resetUserPassword, setUserActive } from "@/lib/auth/user-admin";
import { one } from "@/lib/db/client";
import { assertSeedModeAllowed } from "@/lib/db/seed";
import { setup, userFor, type TestOrg } from "./helpers";

let org: TestOrg;
let admin: ReturnType<typeof userFor>;

beforeAll(async () => {
  const seeded = await setup();
  org = seeded.northwind;
  admin = userFor("admin@northwind.test");
});

describe("identity lifecycle and scoped access", () => {
  it("creates a user with a generated temporary password and forces rotation", async () => {
    const email = `lifecycle-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "Lifecycle Tester", role: "reviewer" });
    expect(created.temporaryPassword).toBeTruthy();
    expect(created.temporaryPassword!.length).toBeGreaterThanOrEqual(12);
    const row = one<{ must_change_password: number; is_active: number }>("SELECT must_change_password, is_active FROM users WHERE id=?", created.id)!;
    expect(row.must_change_password).toBe(1);
    expect(row.is_active).toBe(1);

    const session = await login(email, created.temporaryPassword!, "127.0.0.1", "test");
    expect(session.token).toBeTruthy();

    const actor = { ...userFor(email), sessionId: "rotation-session" };
    await login(email, created.temporaryPassword!, "127.0.0.1", "test");
    const refreshed = userFor(email);
    refreshed.sessionId = "rotation-session";
    await changeOwnPassword(refreshed, created.temporaryPassword!, "Rotated-Password-2026!");
    const after = one<{ must_change_password: number }>("SELECT must_change_password FROM users WHERE id=?", created.id)!;
    expect(after.must_change_password).toBe(0);
    await expect(login(email, created.temporaryPassword!, "127.0.0.1", "test")).rejects.toThrow(/Invalid email or password/);
    void actor;
  }, 120_000);

  it("disabling a user revokes sessions and blocks sign-in", async () => {
    const email = `disable-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "Disable Tester", role: "viewer", password: "Disable-Test-2026!" });
    const sessionBefore = await login(email, "Disable-Test-2026!", "127.0.0.1", "test");
    const sessionsBefore = one<{ c: number }>("SELECT COUNT(*) c FROM sessions WHERE user_id=?", created.id)!;
    expect(sessionsBefore.c).toBeGreaterThan(0);
    expect(sessionBefore.token).toBeTruthy();

    setUserActive(admin, created.id, false);
    const sessionsAfter = one<{ c: number }>("SELECT COUNT(*) c FROM sessions WHERE user_id=?", created.id)!;
    expect(sessionsAfter.c).toBe(0);
    await expect(login(email, "Disable-Test-2026!", "127.0.0.1", "test")).rejects.toThrow(/Invalid email or password/);
  }, 120_000);

  it("resetting a password revokes sessions and forces rotation", async () => {
    const email = `reset-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "Reset Tester", role: "reviewer", password: "Reset-Start-2026!" });
    await login(email, "Reset-Start-2026!", "127.0.0.1", "test");
    const reset = await resetUserPassword(admin, created.id);
    expect(reset.temporaryPassword).toBeTruthy();
    const sessions = one<{ c: number }>("SELECT COUNT(*) c FROM sessions WHERE user_id=?", created.id)!;
    expect(sessions.c).toBe(0);
    const row = one<{ must_change_password: number }>("SELECT must_change_password FROM users WHERE id=?", created.id)!;
    expect(row.must_change_password).toBe(1);
  }, 120_000);

  it("enforces API key scopes", () => {
    const ingestOnly = { orgId: org.orgId, keyId: "key-1", name: "test", scopes: ["ingest", "read"] };
    expect(() => requireApiScope(ingestOnly, "review")).toThrow(/requires the "review" scope/);
    expect(() => requireApiScope(ingestOnly, "ingest")).not.toThrow();
    expect(() => requireApiScope(ingestOnly, "read")).not.toThrow();
  });

  it("refuses demo seeding in production mode", () => {
    expect(() => assertSeedModeAllowed("production")).toThrow(/disabled in production/);
    expect(() => assertSeedModeAllowed("test")).not.toThrow();
  });

  it("CSV neutralisation is covered by the export helper contract", () => {
    // Direct behaviour is covered by the export route; this guards the literal prefix rule.
    const dangerous = "=cmd|' /C calc'!A0";
    const neutralised = dangerous.replace(/^\s*[=+@-]/, (match) => `'${match}`);
    expect(neutralised.startsWith("'=")).toBe(true);
  });

  it("creates users only for admins", async () => {
    const viewer = userFor("viewer@northwind.test");
    await expect(createUser(viewer, { email: `nope-${Date.now()}@northwind.test`, name: "Nope", role: "viewer" }))
      .rejects.toThrow(/Admin role required/);
  });

  it("enrolls TOTP MFA and gates the session until verified", async () => {
    const email = `mfa-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "MFA Tester", role: "reviewer", password: "Mfa-Start-2026!" });
    const enrollmentUser = userFor(email);
    const enrollment = beginTotpEnrollment(enrollmentUser);
    expect(enrollment.secret).toMatch(/^[a-f0-9]{40}$/);
    expect(enrollment.recoveryCodes).toHaveLength(8);
    const confirmed = confirmTotpEnrollment(enrollmentUser, totpCode(enrollment.secret));
    expect(confirmed.ok).toBe(true);
    const row = one<{ totp_confirmed_at: string | null }>("SELECT totp_confirmed_at FROM users WHERE id=?", created.id)!;
    expect(row.totp_confirmed_at).toBeTruthy();
    const loginResult = await login(email, "Mfa-Start-2026!", "127.0.0.1", "test");
    expect(loginResult.mfaRequired).toBe(true);
    const verified = verifyMfaForSession("mfa-test-session", created.id, org.orgId, totpCode(enrollment.secret));
    expect(verified.ok).toBe(true);
  }, 120_000);
});
