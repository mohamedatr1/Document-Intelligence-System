# Vercel Deployment

This application runs as a Vercel-native deployment:

- **Compute**: Next.js App Router on Vercel Functions (Node.js 24, region `iad1`).
- **Database**: Neon Postgres via `@neondatabase/serverless` (`DATABASE_URL`). Migrations run
  lazily under an advisory lock; queries use the async DB helpers in `src/lib/db/client.ts`.
- **Document storage**: private Vercel Blob (`BLOB_READ_WRITE_TOKEN`, or `BLOB_STORE_ID`).
  Originals and rendered page images are only readable through authenticated API routes.
- **Pipeline**: Vercel Queues topic `docintel-pipeline` consumed by
  `src/app/api/queues/pipeline/route.ts`; each stage is leased in Postgres with idempotent
  completion, retries and dead-letter handling.
- **Uploads**: the upload form and `POST /api/documents` (multipart field `category` or JSON
  `category`) accept an optional category override: `invoice`, `receipt`, `purchase_order`,
  `contract`, `registration_form` or `generic`. The API v1 endpoint accepts form field `category`
  or header `X-Category`. The override is stored on the pipeline run and applied on the first
  classification pass. Files up to 3.5 MB use the multipart route; larger files use direct-to-Blob
  client uploads via `/api/blob/upload` and then metadata ingestion at `POST /api/documents`.
- **Maintenance**: Vercel Cron calls `GET /api/maintenance/cron` daily at 03:00 UTC with
  `Authorization: Bearer $CRON_SECRET` to reclaim expired leases and apply retention.
- **Self-service accounts**: `/register` creates an isolated workspace/organisation with the
  registrant as owner. Signup requires email verification (24-hour single-use link, resend
  at `/verify-email`) before sign-in. `/forgot-password` emails a 30-minute one-time reset link
  through Resend SMTP (`smtp.resend.com:465`, user `resend`, password `RESEND_API_KEY`).
- **Abuse controls**: per-IP signup/reset rate limits, per-workspace monthly document, storage
  and active-member quotas (defaults 500 docs / 2048 MB / 20 members; override per org via
  `org_settings` key `quota`). Usage is shown in Settings → Usage & quotas.
- **MFA skip policy**: MFA setup can only be deferred when `DOC_INTEL_ALLOW_MFA_SKIP=true`, once per
  account, and only for `DOC_INTEL_MFA_SKIP_HOURS` hours. After expiry the user is prompted again
  and cannot re-skip. Set the flag to `false` for normal operation.
- **Offboarding**: non-owner users can delete/anonymise their own account; owners can
  permanently delete the workspace with password + slug confirmation in Settings → Danger zone.
- **Operations**: `/api/health/ready` checks DB connectivity and storage configuration for uptime
  probes; run `npm run load:test` for a baseline smoke load test. See `docs/BACKUP_RECOVERY.md`
  for tested Postgres/Blob backup and restore procedures and key-escrow requirements.
- **Legal pages**: `/privacy`, `/terms`, `/data-retention`, `/dpa` (templates requiring legal
  entity details and counsel review before commercial launch).
- **OCR**: Tesseract.js runs in the function with bundled English, French and Arabic
  `assets/tessdata/{eng,fra,ara}.traineddata` (default `DOC_INTEL_OCR_LANGS=eng+fra+ara`).
- **Structured formats**: DOCX paragraphs/tables and XLSX cells are parsed directly from
  Office XML via JSZip/XML parsing (no LibreOffice, no OCR). XLSX cell styles are applied:
  dates are converted from Excel serials, currency/percentage formats are rendered cleanly,
  floating-point noise is rounded per format, merged cells, column widths, font sizes and
  alignments are preserved, and both XLSX and CSV/TSV get a structured table preview
  (`pages.table_json`) in the review workspace with evidence-cell highlighting. XLSX content
  is classified automatically when it matches a schema (e.g. invoice) and otherwise falls back
  to `tabular`; missing required fields in spreadsheet/docx form templates remain visible as
  empty manual-fill review items instead of being guessed. DOCX tables keep per-cell columns.
  Classification and extraction cover English, French and Arabic business documents,
  including Arabic-Indic digits and DZD/DA/دج currency notation; bracket placeholders such as
  `[date]` or `[الرقم]` are not extracted as values. CSV/TSV supports comma, semicolon, tab
  and pipe delimiters, quoted fields/newlines, UTF-8/UTF-16, Windows-1256 (Arabic) and
  Windows-1252 (French), localized decimal/thousands separators, and is always classified as
  `tabular` (never assumed to be an invoice). Text/DOCX previews also highlight the selected
  field's source line. CSV exports neutralise `=`, `+`, `-` and `@` formula injection.
  Limits: 2,000 rows and 200 columns by default (`DOC_INTEL_MAX_TABULAR_*`).

## Required configuration

Set these in the Vercel project (Production, Preview and Development as appropriate):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon Postgres connection string |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob read/write token (added by the Blob integration) |
| `DOC_INTEL_EXTRACTION_PROVIDER` | `heuristic` keeps documents offline; live providers require a data-handling decision |
| `DOC_INTEL_EMBEDDED_WORKER` | `false` on Vercel (queue triggers process jobs) |
| `DOC_INTEL_COOKIE_SECURE` | `true` (HTTPS only) |
| `DOC_INTEL_TRUSTED_PROXY_HOPS` | `1` behind Vercel's proxy |
| `DOC_INTEL_PUBLIC_ORIGIN` | `https://documents.mbattari.com` |
| `DOC_INTEL_REQUIRE_MFA_FOR_ADMINS` | `true` |
| `DOC_INTEL_OCR_LANGS` | `eng+fra+ara` (bundled data; add matching traineddata to `assets/tessdata` before adding languages) |
| `DOC_INTEL_ENCRYPTION_KEY` | 32-byte hex key for at-rest blob encryption |
| `DOC_INTEL_APPROVAL_SIGNING_KEY` | HMAC key for approval snapshots |
| `CRON_SECRET` | Shared secret sent by Vercel Cron |
| `RESEND_API_KEY` | Resend API key used as the SMTP password for password-reset email |
| `EMAIL_FROM` | Verified sender, e.g. `Document Intelligence <no-reply@mbattari.com>` |
| `DOC_INTEL_ALLOW_MFA_SKIP` | Set `true` only for a time-limited onboarding grace window (default `false`) |
| `DOC_INTEL_MFA_SKIP_HOURS` | Hours before skipped MFA setup is enforced again (default 24, capped at 168) |
| `DOC_INTEL_QUOTA_DOCS_PER_MONTH` | Default monthly new-document quota per workspace (default 500) |
| `DOC_INTEL_QUOTA_STORAGE_MB` | Default storage quota per workspace (default 2048 MB) |
| `DOC_INTEL_QUOTA_MAX_MEMBERS` | Default active member quota per workspace (default 20) |
| `DOC_INTEL_MAX_OCR_PAGES` | OCR page limit per document (default 10 on Vercel, 60 locally) |

`vercel.json` declares the queue trigger (`experimentalTriggers` topic `docintel-pipeline`),
function durations and the daily cron. `next.config.ts` traces the PDF.js worker,
Tesseract.js runtime packages and OCR traineddata into the serverless bundle.

## First deployment / owner bootstrap

1. Link the project and database/Blob integrations.
2. Deploy from the release branch (Production Branch in Vercel).
3. Apply migrations (also runs automatically on first DB access) and bootstrap the first owner:

   ```bash
   npx vercel env pull .env.production.local --environment=production
   node --env-file=.env.production.local --import tsx scripts/bootstrap-admin.ts
   # with BOOTSTRAP_ORG_SLUG/NAME, BOOTSTRAP_OWNER_EMAIL/NAME/PASSWORD set
   ```

   The script creates the owner with `must_change_password=1`.

4. The owner signs in, rotates the temporary password, and enrolls TOTP MFA before the
   workspace opens.

## Custom domain

In Vercel, add `documents.mbattari.com` to the project. At Namecheap (`mbattari.com` DNS),
create a CNAME record:

- Host: `documents`
- Target: `323ef73ad5cc5519.vercel-dns-017.com`
- TTL: Automatic

Wait for DNS propagation, then verify TLS and the production endpoints on the custom domain.
Vercel issues and renews the certificate automatically.

## Local tests

Tests run against a separate Neon test database and local blob storage (no production data):

```bash
# .env.test.local: DATABASE_URL=<test database>, DATABASE_URL_UNPOOLED optional
npm test
```

The test runner forces `DOC_INTEL_BLOB_DRIVER=local`, `DOC_INTEL_QUEUE_MODE=inline`,
`DOC_INTEL_OCR_LANGS=eng+fra+ara` and `DOC_INTEL_EXTRACTION_PROVIDER=heuristic`.

## Operational notes and limits

- The Vercel team is currently on **Hobby**. Vercel's terms do not allow commercial,
  client-facing use on Hobby; upgrade to Pro before onboarding real clients.
- Function requests are capped at 300 seconds in `vercel.json`. Very large scanned PDFs near
  the 25 MB / 60-page limits may exceed this; keep scan batches modest or raise limits on a
  plan with longer function durations.
- Vercel Queues is used in its public beta form. Jobs remain durable in Postgres, so failed
  deliveries can be inspected and reclaimed.
- OCR is English-only and synthetic QA results are in `docs/OCR_QUALITY.md`; real client scans
  still require sample-based quality review before promising accuracy.
- Do not replace the root Zoho MX records with Resend receiving MX records; disable Resend
  receiving at the root domain and verify only sending (DKIM/SPF) if Resend marks the domain
  pending because of the receiving MX record.
- Legacy binary formats `.doc`, `.xls` and arbitrary ZIP archives are not parsed directly; convert
  them to `.docx`, `.xlsx` or PDF first. The supported upload set is PDF, PNG, JPEG, DOCX, XLSX,
  CSV, TSV, TXT, Markdown and JSON.
- `npm run backup` / `verify-backup.ts` remain local SQLite-era utilities and are not part of
  the Vercel backup path. Use Neon backups/point-in-time recovery and Vercel Blob's
  durability; periodically test restore procedures.
- The default extractor is the deterministic `heuristic` engine and English OCR is bundled.
  Do not enable a live model provider or additional OCR languages without reviewing data
  handling and adding the corresponding assets.
