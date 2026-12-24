# Document Intelligence System

A document processing, extraction and verification platform. Unstructured business documents become structured records **with source evidence, independent validation and human approval** — not model output trusted by default.

Built as a Vercel-native Next.js application with Neon Postgres, private Vercel Blob storage, a durable Vercel Queues-backed job pipeline, a local OCR/layout stack, a deterministic extraction engine (plus an optional live-model adapter), and a review workspace that refuses to approve unsupported values.

---

## What it does

- **Ingest** PDF, PNG, JPEG, DOCX, XLSX, CSV, TSV, TXT, Markdown and JSON by upload, batch upload or authenticated API. Bytes are sniffed (never the filename), structurally parsed, hashed and stored privately. DOCX and XLSX are read directly from Office XML without LibreOffice; DOCX tables preserve per-cell columns, XLSX cell formats/merged cells/column widths are applied, and dates, currencies, percentages and rounded numbers display cleanly in a structured table preview. Multilingual classification and extraction cover English, French and Arabic business documents (invoices, purchase orders, receipts, contracts, forms), including Arabic-Indic digits and DZD/DA/دج currency notation; blank form placeholders are not extracted as values and missing required fields remain visible manual-fill items. XLSX content is classified automatically with a tabular fallback; CSV/TSV is parsed as tabular rows without OCR; CSV export neutralises spreadsheet formula injection. Uploaders can choose an optional category override (invoice, receipt, purchase order, contract, registration form, generic) applied on the first pipeline run.
- **Deduplicate** identical content by SHA-256; explicit new versions are preserved with full history.
- **Classify** into invoice, receipt, purchase order, contract, registration form or `unknown`. The classifier abstains when evidence is weak or split.
- **Read** documents with a positioned text layer (PDF.js) and rasterise pages with PDFium. Pages without a text layer are OCR'd locally with Tesseract (WASM). The source of every page's text is recorded.
- **Extract** deterministically without a model: multilingual label lexicons, layout/column geometry, DOCX/XLSX parsers, line-item table extraction, discount-percentage-aware math, purchase-order subtotal/tax/discount/delivery/payment fields, contract metadata and clause extraction across all pages, Arabic official-journal classification with page-by-page content, Arabic RTL PDF text-layer reconstruction, and strict validation. Blank template fields remain explicit manual-fill items; ambiguous or conflicting data is never guessed. Small images are upscaled and washed-out scans get contrast stretching before OCR; clean digital renders are left untouched. DOCX headers/footers are parsed with the body.
- **Extract** with a deterministic rule engine (offline default, used by tests and production) or an optional OpenAI-compatible adapter (disabled in production). Output is constrained by strict Zod schemas.
- **Trace** every field to a page, a verified quote and a bounding box. A quote that cannot be found is reported as unsupported, never as verified.
- **Validate** with rules independent of extraction: required fields, totals reconciliation, line math, date order, duplicates, evidence support, OCR quality and prompt-injection indicators.
- **Register** self-service client profiles, each in an isolated workspace, with email verification, per-workspace document/storage/member quotas, and emailed password reset links through Resend SMTP. MFA setup can be deferred only when explicitly enabled and only for a time-limited window.
- **Review** in a purpose-built workspace: page viewer with evidence highlights, field-level approve/correct/reject, ordered review workflow, document approval gate and immutable approval snapshots.
- **Offboard** with session revocation, self-service account anonymisation/deletion, owner workspace deletion, and documented audit/retention guidance.
- **Operate** through a durable lease-based queue with retries, backoff, dead-letter handling, crash recovery, cancellation and reprocessing.
- **Measure** extraction quality with a reproducible synthetic benchmark (17 cases) executed through the real pipeline.

## Quick start

Requirements: **Node.js 24.x**, npm, and a PostgreSQL database (`DATABASE_URL`, e.g. Neon).
For local development without Vercel Blob, leave `BLOB_READ_WRITE_TOKEN` unset to use the
local filesystem store.

```bash
npm install
cp .env.example .env.local   # set DATABASE_URL (and other secrets)
npm run seed                 # migrations + organisations, users, schemas, categories
npm run demo:seed            # optional: clearly-labelled synthetic demo documents
npm run dev                  # http://localhost:3000
```

The embedded worker starts with the app locally unless `DOC_INTEL_EMBEDDED_WORKER=false`.
On Vercel the embedded worker is disabled and queue triggers process jobs.

Sign in with a seeded development account (password shown by `npm run seed`; development builds prefill the login form):

| Account | Role | Organisation |
|---|---|---|
| `admin@northwind.test` | owner | Northwind Shared Services |
| `reviewer@northwind.test` | reviewer | Northwind Shared Services |
| `viewer@northwind.test` | viewer | Northwind Shared Services |
| `admin@contoso.test` | owner | Contoso Holdings (isolation demo) |

> Seeded documents and the benchmark are synthetic. Development credentials must not be used in a real deployment.

## Common commands

| Command | Purpose |
|---|---|
| `npm run dev` | Development server + embedded worker |
| `npm run build` / `npm start` | Production build / production server |
| `npm run worker` | Standalone worker (disable the embedded one first) |
| `npm run db:migrate` | Apply migrations |
| `npm run seed` | Development only: organisations, demo users, schemas, categories, API key. Refuses `NODE_ENV=production`. |
| `npm run bootstrap:admin` | Production: creates the first owner from `BOOTSTRAP_OWNER_*` env vars |
| `npm run demo:seed` | Ingest labelled synthetic demo documents |
| `npm run test` | Vitest unit + integration suite |
| `npm run test:e2e` | Build and run Playwright browser tests |
| `npm run bench:generate` | Generate the synthetic benchmark dataset |
| `npm run bench:run` | Execute the real pipeline over the benchmark and store measured results |
| `npm run retention` | Purge soft-deleted documents past retention; clean expired sessions/keys |
| `npm run backup` | Local-only legacy SQLite backup utility; not used for Neon/Vercel Blob |
| `npm run release:check` | Fail if `.env`, the runtime DB, blobs or logs would ship |
| `npm run smoke` | Run one synthetic document through the pipeline and print every stage |
| `npm run typecheck` | TypeScript check |

## Deployment

Production is deployed on **Vercel** at `https://documents.mbattari.com` with:

- **Neon Postgres** (`DATABASE_URL`) for application state, sessions, audit events and jobs.
- **Private Vercel Blob** for originals and rendered pages, served only through authenticated routes.
- **Vercel Queues** topic `docintel-pipeline` consumed by `/api/queues/pipeline`, with durable
  leases/retries in Postgres and direct-to-Blob client uploads for files over 3.5 MB.
- **Vercel Cron** at `/api/maintenance/cron` (03:00 UTC daily) for lease reclamation and retention.

Deploy through the Vercel Git integration (project `document-intelligence-system`). Full setup,
environment variables, owner bootstrap, DNS and operational limits are documented in
[docs/VERCEL_DEPLOYMENT.md](docs/VERCEL_DEPLOYMENT.md).

Local production-mode runs still work with Postgres plus the filesystem blob fallback
(`DOC_INTEL_BLOB_DRIVER=local`, embedded worker or `npm run worker`), but Vercel is the supported
deployment for this repository. Production defaults: secure cookies (HTTPS required), HSTS,
30-minute idle session timeout, durable login rate limiting, scoped API keys, CSV formula
neutralisation, generic 500 errors with a correlation id, and an unauthenticated
`/api/health/live` probe.

## Verification in one minute

```bash
npm run typecheck
npm run test            # 119 tests, 15 files
npm run test:e2e        # 3 browser tests (builds first)
npm run bench:run       # prints measured metrics, writes benchmark/runs/<id>.json
npm run release:check
```

Current results (actual executed runs, synthetic dataset, offline provider): field accuracy **97.06%**, precision **97.90%**, recall **97.06%**, evidence support **99.58%**, classification **100%**, unsupported extractions **0%**. Live OpenCode Go: **90–94%** field accuracy, 96–97% evidence, 30.5–106.7 s p95 latency. Full methodology and caveats: [docs/EVALUATION.md](docs/EVALUATION.md).

## Documentation

| Document | Contents |
|---|---|
| [docs/VERCEL_DEPLOYMENT.md](docs/VERCEL_DEPLOYMENT.md) | Vercel architecture, environment variables, domain DNS, queue/cron setup, limits |
| [docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md) | Tested PostgreSQL/Vercel Blob backup and restore runbook + key escrow checklist |
| [docs/OCR_QUALITY.md](docs/OCR_QUALITY.md) | Synthetic OCR measurements, limitations and real-client-scan evaluation procedure |
| [docs/SECURITY_REVIEW_2026-12-22.md](docs/SECURITY_REVIEW_2026-12-22.md) | Security review findings, fixes and residual external items |
| [docs/MONITORING.md](docs/MONITORING.md) | Health probes, alert signals, cost/usage monitoring and load-test baseline |
| [Privacy](/privacy) · [Terms](/terms) · [Data retention](/data-retention) · [DPA](/dpa) | Client-facing legal and retention templates |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Runbook: recovery, worker separation, retention, scaling limits |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, domain model, pipeline, queue, security boundaries (original local design; see Vercel deployment notes) |
| [docs/ADRS.md](docs/ADRS.md) | Architecture decision records with alternatives and consequences (original local design) |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, adversarial test coverage, residual risks |
| [docs/EVALUATION.md](docs/EVALUATION.md) | Benchmark dataset, metric definitions, actual results, limitations |
| [docs/ENGINEERING_REPORT.md](docs/ENGINEERING_REPORT.md) | The full evidence-based engineering report (20 sections) |
| [SUMMARY.md](SUMMARY.md) | What was built, how, and the procedures followed |

## Honest limitations

- Production runs on Vercel in a single region (`iad1`) with Neon Postgres, private Vercel Blob
  and Vercel Queues. Serverless function execution is capped at 300 seconds per request; very
  large scanned PDFs near the 25 MB / 60-page limits may need splitting or a longer-duration plan.
- The Vercel team is on the Hobby plan. Vercel's terms do not permit commercial client-facing use
  on Hobby; upgrade to Pro before onboarding real clients.
- The code-default extractor (and the one automated tests/E2E force) is a deterministic rule
  engine tuned to common business layouts, not a general-purpose model. Its measured accuracy
  applies to this synthetic dataset only. Live OpenCode Go benchmarks were measured separately
  (see below); production is configured with `DOC_INTEL_EXTRACTION_PROVIDER=heuristic` so
  documents stay offline by default.
- OCR bundles English, French and Arabic language data in `assets/tessdata`
  (`DOC_INTEL_OCR_LANGS=eng+fra+ara`), so Arabic/French scans and images can be OCR'd locally.
  German/French/Spanish/Arabic label lexicons work for digital text. Synthetic OCR results and
  real-image checks are recorded in `docs/OCR_QUALITY.md`; every client's real scan quality still
  requires per-client ground-truth evaluation. Image-only OCR pages are capped (default 10 on
  Vercel) to avoid the 300-second function limit. Ambiguous slash dates (e.g. `3/7/2018`) are
  deliberately left for manual entry rather than guessed.
- The live model adapter is implemented and schema-constrained; historical benchmark runs
  against OpenCode Go measured **93.79% and 90.08%** field accuracy, 96–97% evidence support and
  30.5–106.7 s p95. Line-item recall is inconsistent, so the deterministic extractor is the
  production default. Live providers are not enabled in this deployment.
- Blobs are encrypted with AES-256-GCM envelopes when `DOC_INTEL_ENCRYPTION_KEY` is set and
  stored in a private Vercel Blob store; the database is hosted in Neon. Back up the encryption
  key separately — losing it makes encrypted blobs unrecoverable.
- Approvals are HMAC-signed when `DOC_INTEL_APPROVAL_SIGNING_KEY` is set (in addition to the
  snapshot hash); an external trust anchor / PKI remains out of scope.
- No SSO/SCIM. TOTP MFA with recovery codes is built in (`/settings/mfa`) and enforced for admins
  in production (`DOC_INTEL_REQUIRE_MFA_FOR_ADMINS=true`). “Skip for now” is disabled by default;
  when explicitly enabled with `DOC_INTEL_ALLOW_MFA_SKIP=true`, it is time-limited by
  `DOC_INTEL_MFA_SKIP_HOURS` and audited. Password-reset and verification email are sent through
  Resend SMTP (`RESEND_API_KEY`, `EMAIL_FROM`). Use `docs/BACKUP_RECOVERY.md` for tested
  PostgreSQL/Blob backup and restore steps and mandatory key escrow; legacy `npm run backup`
  remains a local SQLite-era utility.
- Legal pages (`/privacy`, `/terms`, `/data-retention`, `/dpa`) are templates: complete the
  bracketed entity/address/jurisdiction/contact details and obtain legal review before
  commercial launch. External uptime/error-alerting accounts and monitoring alerts still need to
  be configured by the operator; `/api/health/ready` and `npm run load:test` provide the
  technical hooks and baseline.

## Licence and synthetic data

All sample documents and credentials are generated for this project. Do not upload personal or customer documents to a live model provider without an approved data-handling decision.
