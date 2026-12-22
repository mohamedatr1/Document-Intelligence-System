import { beforeAll, describe, expect, it } from "vitest";
import { login, requireApiScope, beginTotpEnrollment, confirmTotpEnrollment, verifyMfaForSession, assertMfaSatisfied, adminMfaEnforced, requiresMfaEnrollment } from "@/lib/auth/session";
import { consumeRecoveryCode, generateRecoveryCodes, hashRecoveryCodes, totpCode } from "@/lib/auth/totp";
import { changeOwnPassword, createUser, resetUserPassword, setUserActive } from "@/lib/auth/user-admin";
import { one } from "@/lib/db/client";
import { assertSeedModeAllowed } from "@/lib/db/seed";
import { config } from "@/lib/config";
import { buildApprovedFieldsCsv, csvEscape } from "@/lib/export/csv";
import { setup, userFor, type TestOrg } from "./helpers";

let org: TestOrg;
let admin: Awaited<ReturnType<typeof userFor>>;

beforeAll(async () => {
  const seeded = await setup();
  org = seeded.northwind;
  admin = await userFor("admin@northwind.test");
});

describe("identity lifecycle and scoped access", () => {
  it("creates a user with a generated temporary password and forces rotation", async () => {
    const email = `lifecycle-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "Lifecycle Tester", role: "reviewer" });
    expect(created.temporaryPassword).toBeTruthy();
    expect(created.temporaryPassword!.length).toBeGreaterThanOrEqual(12);
    const row = (await one<{ must_change_password: number; is_active: number }>("SELECT must_change_password, is_active FROM users WHERE id=?", created.id))!;
    expect(row.must_change_password).toBe(1);
    expect(row.is_active).toBe(1);

    const session = await login(email, created.temporaryPassword!, "127.0.0.1", "test");
    expect(session.token).toBeTruthy();

    const actor = { ...(await userFor(email)), sessionId: "rotation-session" };
    await login(email, created.temporaryPassword!, "127.0.0.1", "test");
    const refreshed = await userFor(email);
    refreshed.sessionId = "rotation-session";
    await changeOwnPassword(refreshed, created.temporaryPassword!, "Rotated-Password-2026!");
    const after = (await one<{ must_change_password: number }>("SELECT must_change_password FROM users WHERE id=?", created.id))!;
    expect(after.must_change_password).toBe(0);
    await expect(login(email, created.temporaryPassword!, "127.0.0.1", "test")).rejects.toThrow(/Invalid email or password/);
    void actor;
  }, 120_000);

  it("disabling a user revokes sessions and blocks sign-in", async () => {
    const email = `disable-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "Disable Tester", role: "viewer", password: "Disable-Test-2026!" });
    const sessionBefore = await login(email, "Disable-Test-2026!", "127.0.0.1", "test");
    const sessionsBefore = (await one<{ c: number }>("SELECT COUNT(*) c FROM sessions WHERE user_id=?", created.id))!;
    expect(sessionsBefore.c).toBeGreaterThan(0);
    expect(sessionBefore.token).toBeTruthy();

    await setUserActive(admin, created.id, false);
    const sessionsAfter = (await one<{ c: number }>("SELECT COUNT(*) c FROM sessions WHERE user_id=?", created.id))!;
    expect(sessionsAfter.c).toBe(0);
    await expect(login(email, "Disable-Test-2026!", "127.0.0.1", "test")).rejects.toThrow(/Invalid email or password/);
  }, 120_000);

  it("resetting a password revokes sessions and forces rotation", async () => {
    const email = `reset-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "Reset Tester", role: "reviewer", password: "Reset-Start-2026!" });
    await login(email, "Reset-Start-2026!", "127.0.0.1", "test");
    const reset = await resetUserPassword(admin, created.id);
    expect(reset.temporaryPassword).toBeTruthy();
    const sessions = (await one<{ c: number }>("SELECT COUNT(*) c FROM sessions WHERE user_id=?", created.id))!;
    expect(sessions.c).toBe(0);
    const row = (await one<{ must_change_password: number }>("SELECT must_change_password FROM users WHERE id=?", created.id))!;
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

  it("exports CSV as UTF-8 with BOM, locale-safe dates/numbers and neutralised formulas", () => {
    const csv = buildApprovedFieldsCsv([
      { field_path: "issue_date", label: "Issue date", data_type: "date", currentValue: "2026-12-14", status: "approved", corrected: false, evidence: [{ page_no: 1, verified: 1, snippet: "Date d'émission : 14/12/2026" }] },
      { field_path: "total_amount", label: "Total", data_type: "number", currentValue: 582624, status: "approved", corrected: false, evidence: [{ page_no: 1, verified: 1, snippet: "NET À PAYER (TTC) : 582 624,00 DA" }] },
      { field_path: "payment_terms", label: "Payment terms", data_type: "string", currentValue: "Espèces (comptant à la livraison)", status: "approved", corrected: false, evidence: [] },
      { field_path: "note", label: "Note", data_type: "string", currentValue: '=HYPERLINK("http://example.invalid")', status: "approved", corrected: false, evidence: [] },
    ]);
    // UTF-8 BOM so Excel does not decode accented text as ANSI.
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.startsWith("\uFEFFfield_path,label,value,status,corrected,evidence_page,evidence_verified,evidence_snippet\r\n")).toBe(true);
    // ISO dates stay ISO text in spreadsheets instead of becoming 12/14/2026.
    expect(csv).toContain('"=""2026-12-14"""');
    // Raw numbers (no locale-ambiguous thousands separators).
    expect(csv).toContain(",582624,approved,");
    expect(csv).toContain("Espèces (comptant à la livraison)");
    // Document-supplied formulas are neutralised.
    expect(csv).toContain(`"'=HYPERLINK(""http://example.invalid"")"`);
    expect(csvEscape("=cmd|' /C calc'!A0").startsWith("'=")).toBe(true);
  });

  it("creates users only for admins", async () => {
    const viewer = await userFor("viewer@northwind.test");
    await expect(createUser(viewer, { email: `nope-${Date.now()}@northwind.test`, name: "Nope", role: "viewer" }))
      .rejects.toThrow(/Admin role required/);
  });

  it("enrolls TOTP MFA and gates the session until verified", async () => {
    const email = `mfa-${Date.now()}@northwind.test`;
    const created = await createUser(admin, { email, name: "MFA Tester", role: "reviewer", password: "Mfa-Start-2026!" });
    const enrollmentUser = await userFor(email);
    const enrollment = await beginTotpEnrollment(enrollmentUser);
    expect(enrollment.secret).toMatch(/^[a-f0-9]{40}$/);
    expect(enrollment.recoveryCodes).toHaveLength(8);
    const confirmed = await confirmTotpEnrollment(enrollmentUser, totpCode(enrollment.secret));
    expect(confirmed.ok).toBe(true);
    expect(confirmed.recoveryCodes).toHaveLength(8);
    const row = (await one<{ totp_confirmed_at: string | null }>("SELECT totp_confirmed_at FROM users WHERE id=?", created.id))!;
    expect(row.totp_confirmed_at).toBeTruthy();
    const loginResult = await login(email, "Mfa-Start-2026!", "127.0.0.1", "test");
    expect(loginResult.mfaRequired).toBe(true);
    const verified = await verifyMfaForSession("mfa-test-session", created.id, org.orgId, totpCode(enrollment.secret));
    expect(verified.ok).toBe(true);

    // Recovery codes are single-use and accepted after hyphen/whitespace normalization.
    const recoveryCode = confirmed.recoveryCodes[0];
    expect((await verifyMfaForSession("mfa-recovery-session-1", created.id, org.orgId, recoveryCode.toLowerCase())).ok).toBe(true);
    await expect(verifyMfaForSession("mfa-recovery-session-2", created.id, org.orgId, recoveryCode)).rejects.toThrow(/Invalid authenticator or recovery code/i);
    expect((await verifyMfaForSession("mfa-recovery-session-3", created.id, org.orgId, confirmed.recoveryCodes[1])).ok).toBe(true);
  }, 120_000);

  it("hashes and consumes recovery codes individually", () => {
    const codes = generateRecoveryCodes(3);
    const stored = hashRecoveryCodes(codes);
    expect(stored).toContain('"version":2');
    const first = consumeRecoveryCode(codes[1], stored);
    expect(first.matched).toBe(true);
    expect(consumeRecoveryCode(codes[1], first.remaining).matched).toBe(false);
    const second = consumeRecoveryCode(codes[0], first.remaining);
    expect(second.matched).toBe(true);
    expect(consumeRecoveryCode("0000-00000000", stored).matched).toBe(false);
    // Legacy full-set hashes fail closed instead of matching an arbitrary single code.
    expect(consumeRecoveryCode(codes[0], "legacy-hash").matched).toBe(false);
  });

  it("computes admin MFA enforcement and blocks unsatisfied admin sessions", async () => {
    expect(adminMfaEnforced("owner", true)).toBe(true);
    expect(adminMfaEnforced("admin", true)).toBe(true);
    expect(adminMfaEnforced("reviewer", true)).toBe(false);
    expect(adminMfaEnforced("owner", false)).toBe(false);
    expect(requiresMfaEnrollment({ role: "owner", mfaEnabled: false }, true)).toBe(true);
    expect(requiresMfaEnrollment({ role: "owner", mfaEnabled: true }, true)).toBe(false);
    expect(requiresMfaEnrollment({ role: "reviewer", mfaEnabled: false }, true)).toBe(false);
    const owner = { ...(await userFor("admin@northwind.test")), mfaEnabled: false, mfaVerified: false };
    const security = config.security as { mfaRequiredForAdmins: boolean };
    const original = security.mfaRequiredForAdmins;
    try {
      security.mfaRequiredForAdmins = true;
      expect(() => assertMfaSatisfied(owner)).toThrow(/MFA enrollment required/i);
    } finally {
      security.mfaRequiredForAdmins = original;
    }
  });
});
