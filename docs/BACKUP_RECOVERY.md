# Backup & Recovery Runbook

Tested on 22 December 2026 against the Neon `docintel_test` database and the private Vercel Blob store.

## Recovery objectives (recommended targets)

- **Postgres RPO**: continuous / point-in-time via Neon; logical backup at least daily if keeping an offsite copy.
- **Blob RPO**: daily inventory + copy for critical workspaces, or rely on Vercel Blob durability for short-term recovery.
- **RTO**: restore database and blobs to a clean environment, update `DATABASE_URL`/`BLOB_READ_WRITE_TOKEN`, deploy, verify `/api/health/ready`, then run smoke tests.

## 1. PostgreSQL logical backup and restore

Commands (run with the target environment loaded; use `NODE_ENV=test` or a test `DATABASE_URL` for restore drills):

```bash
npm run backup:postgres -- --out backups/postgres-YYYY-MM-DD
npm run restore:postgres -- backups/postgres-YYYY-MM-DD
```

The backup writes one JSON file per public table plus `manifest.json` containing table row counts and SHA-256 checksums. Restore:

1. Verifies every checksum.
2. Truncates all public tables with `RESTART IDENTITY CASCADE`.
3. Re-inserts rows in foreign-key dependency order, preserving identity values.
4. Resets identity sequences and verifies every table row count against the manifest.

**Tested evidence (22 Dec 2026)** on Neon `docintel_test`:

- Backup: schema version `7`, `32` tables, `1,803` rows, all manifests generated.
- Restore: checksum pre-check passed, `32` tables, `1,803` rows restored, row-count verification passed.

For production, Neon point-in-time recovery / branches are the primary recovery mechanism. Keep periodic logical backups off-provider (encrypted) if you need protection against account/provider loss.

## 2. Private Vercel Blob backup and restore

```bash
npm run backup:blobs -- --prefix "blobs/" --out backups/blobs-YYYY-MM-DD
npm run restore:blobs -- --in backups/blobs-YYYY-MM-DD --prefix "restore-drill/" --verify
```

Flags:

- `--prefix` on backup limits the export (omit for all objects).
- `--prefix` on restore writes into a new namespace (omit to restore original pathnames; use `--verify`).
- The manifest stores pathname, size, content type, uploaded time and SHA-256 per blob. Restore verifies local checksums and downloads each restored blob to compare SHA-256.

**Tested evidence (22 Dec 2026)**:

- Uploaded a private test blob, ran backup (1 blob, 69 bytes), restored under `restore-test-.../` with `--verify` (1 restored, 1 verified), confirmed matching SHA-256, then deleted both test blobs.

## 3. Encryption keys and escrow (manual, mandatory)

The following secrets are **not** recoverable from database or blob backups and must be stored separately in an access-controlled password manager / secrets vault with an offline emergency copy:

- `DOC_INTEL_ENCRYPTION_KEY` — losing it makes AES-256-GCM encrypted documents and page images unrecoverable.
- `DOC_INTEL_APPROVAL_SIGNING_KEY` — needed to validate approval snapshot signatures.
- `RESEND_API_KEY` / `EMAIL_FROM` — needed to send verification and password-reset emails (rotatable).
- `CRON_SECRET`, `DATABASE_URL`, `BLOB_READ_WRITE_TOKEN` — recoverable by rotating/re-provisioning, but needed for a full restore.
- Vercel/Neon account recovery codes and 2FA backup codes.

Escrow checklist before onboarding clients:

- [ ] Keys stored in password manager/vault with named owners and break-glass access.
- [ ] Key creation date and rotation owner recorded.
- [ ] Restore drill performed against a non-production database and blob namespace.
- [ ] Backup copies encrypted at rest and access logged; no backups in Git or public storage.

## 4. Restore drill procedure

1. Create/restore a Neon branch or backup database from the desired point in time.
2. Run `npm run restore:postgres -- <logical-backup>` only if using logical backup; otherwise use Neon branch restore.
3. Restore blobs to the same pathnames in the target store (or test prefix and adjust storage paths only in an isolated environment).
4. Point a preview deployment at the restored database/blob store.
5. Verify: `/api/health/ready` = 200; login with a test account; open a document and its page image; check approval snapshot signature; check `/audit`; run a test export.
6. Record the drill date, backup timestamp, restore duration, verifier and any discrepancies.
