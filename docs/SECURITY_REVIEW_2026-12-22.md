# Security Review — 22 December 2026

Read-only review of the Vercel-native branch (`feat/vercel-native`, original review of `ba83adf`; fixes in `996e7cc`). Scope: registration, email verification, password reset via Resend SMTP, MFA enrollment/skip, quotas, offboarding/workspace deletion, backup/restore scripts, health endpoint and migration 7.

## Findings and remediation

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Critical | Pending-MFA session could call `/api/auth/mfa/enroll` to overwrite an existing authenticator, then self-confirm and bypass TOTP. | Reject enrollment/confirmation when `mfaEnabled && !mfaVerified` in the route and both `beginTotpEnrollment` and `confirmTotpEnrollment`; regression test added. |
| 2 | High | An `admin` could promote self to `owner`, create owners, or disable/reset an owner. | Owner-role changes/creation and owner account disable/reset now require `owner`; regression test added. |
| 3 | Medium | Account email links fell back to the request `Host` if `DOC_INTEL_PUBLIC_ORIGIN` was unset, enabling token-poisoning via Host header. | Production refuses to build account email links without configured `DOC_INTEL_PUBLIC_ORIGIN`; callers log failures without leaking tokens. |
| 4 | Medium | `/api/auth/mfa/verify` had no rate limit; recovery-code attempts are expensive. | Per-user rate limit (10 per 15 minutes) and failed-attempt audit event added. |
| 5 | Medium | Rate-limit and login-failure counters were read-then-write and lost updates under concurrency. | Single atomic `INSERT … ON CONFLICT … RETURNING` upserts for both counters. |
| 6 | Medium | Quota checks were TOCTOU; idempotency conflict could leave a blob reference increment. | Per-org advisory transaction lock + quota re-check inside ingest/version/inspect/member transactions; `ON CONFLICT DO NOTHING` idempotency reservation; blob release on failed/cached transaction. |
| 7 | Medium | Restore scripts trusted manifest paths (path traversal/arbitrary read + blob overwrite). | Resolve and containment-check manifest files, table names, blob pathnames and restore prefixes; backup scripts tested again. |
| 8 | Low | MFA skip window was renewable forever after expiry. | One-time `mfa_skip_expires_at` deferral; after expiry the user must enroll and cannot re-skip. Production flow re-verified (second skip → 403). |
| 9 | Low | Password change/admin reset did not invalidate outstanding password-reset tokens. | Both functions mark unused reset tokens used in the same transaction. |
| 10 | Low | Unverified registrations could reserve an email forever. | Daily retention cleanup purges expired verification/reset tokens and abandoned sole-owner unverified workspaces older than 7 days. |
| 11 | Low | Production accepted legacy non-`__Host-` session cookie fallback. | Production reads only `__Host-di_session`; local HTTP fallback remains for development. |
| 12 | Low | `assertSameOrigin` accepted `sec-fetch-site: same-site` without Origin. | Only `same-origin` (or non-production) is accepted when Origin is absent. |

## Verification

- Original review found 1 critical, 1 high, 4 medium, 6 low. A follow-up read-only review confirmed **all 12 fixes** with **no remaining high/critical issues or regressions**.
- Regression tests added/updated in `tests/account.test.ts` and `tests/identity.test.ts`.
- Production smoke re-run after fixed deployment: readiness 200, registration 201, unverified login 403, verified login + MFA gate, one-time skip 200, expiry redirect `/mfa`, second skip 403, workspace deletion 200 and org removed.
- `npm audit --omit=dev`: high/critical = 0; residual 2 moderate advisories in `@vercel/queue`/`minimatch` (no non-breaking fix available; monitor upstream). `zod` was upgraded to `4.6.7` to clear a high-severity advisory.
- Full `npm test` (99 tests, 12 files) was rerun after these changes on a freshly reset `docintel_test` database; `docs/MONITORING.md` records the production load-smoke result.

## Residual / external items

- Third-party uptime/error-tracking accounts and alert destinations are operator-managed; hooks and runbook are in `docs/MONITORING.md`.
- Backup signing/encryption keys must be escrowed in the operator's password manager/vault (see `docs/BACKUP_RECOVERY.md`); this cannot be verified from code.
- Legal pages are templates requiring entity details, jurisdiction and legal counsel review before commercial launch.
- Resend dashboard domain status/MX receiving toggle remains an operator dashboard action; root Zoho MX records were left intact and production mail delivery was accepted by Resend SMTP (`email.sent` message IDs in logs).
