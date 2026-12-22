# Engineering report — Document Intelligence System

Date: 2026-12-01 · Environment: Windows workstation, Node.js v24.14.1, npm 11.11.0, no external database. An OpenCode Go key is configured under its own `OPENCODE_GO_API_KEY` variable; live extraction was executed and measured (see §11 and §17).

This report separates **executed and measured** results from items that remain unverified or blocked; such items are labelled as such. No metric is hand-written; every number below comes from a command run in this workspace. The live provider path was executed via OpenCode Go (see §11, §17 and §20).

---

## 1. Executive summary

A complete document intelligence application was built and exercised end to end: ingestion with real file validation and deduplication, a durable five-stage pipeline, local OCR and layout extraction, schema-constrained field extraction with per-field evidence, independent business-rule validation, a review workspace with an evidence viewer and an approval gate, a reproducible benchmark, operational visibility, tenant isolation, and automated tests including browser E2E.

Key measured results (synthetic dataset, offline provider):

- **97.06%** normalised field accuracy, **97.90%** precision, **97.06%** recall over 17 cases.
- **100%** classification accuracy (16/16), correct abstention on an unknown memo.
- **99.58%** evidence support; **0%** unsupported extractions presented.
- **100%** of expected business-rule failures detected.
- **0** processing failures; median 341 ms, p95 3.3 s per document.
- **85** Vitest tests and **3** Playwright tests pass; production build succeeds.

The system is **production-hardened for single-node deployment and portfolio presentation**, not claimed multi-node production scale. Documented gaps: SQLite/`node:sqlite` (experimental), local filesystem storage, no SSO/SCIM or external PKI, a rule extractor whose accuracy is only established on a synthetic dataset, and variable live-model line-item recall. AES-256-GCM blob encryption, TOTP MFA, scoped API keys and HMAC-signed approvals are implemented; live extraction was verified against OpenCode Go.

## 2. Product capabilities delivered

| Capability | Status | Where |
|---|---|---|
| PDF/PNG/JPEG ingestion, batch + API | ✅ implemented, tested | `/api/documents`, `/api/v1/documents` |
| MIME sniffing, structural validation, limits | ✅ tested (9 tests) | `src/lib/ingest/file-validation.ts` |
| Content hashing, dedupe, explicit versions | ✅ tested | `ingest-service.ts`, integration tests |
| Persistent registry and lifecycle | ✅ | `documents`, `document_versions` |
| Classification with abstention | ✅ measured | `src/lib/classification/classifier.ts` |
| Positioned text + page rendering | ✅ | PDF.js + PDFium |
| Real OCR for scans/images | ✅ executed, measured | Tesseract.js, `tests/ocr.test.ts` |
| Mixed document handling | ✅ | per-page text source |
| Schema-constrained extraction | ✅ | Zod schemas, heuristic + model adapters |
| Provider abstraction | ✅ live adapter executed and measured | `ExtractionProvider` |
| Per-field evidence with page/bbox/quote | ✅ measured | `field_evidence`, `associateEvidence` |
| Independent business rules | ✅ measured | `src/lib/validation/rules.ts` |
| Status separation (6 states) | ✅ | fields + validations + reviews + approvals |
| Human review, corrections, audit | ✅ tested + E2E | `review-service.ts`, workspace |
| Approval gate + immutable snapshot | ✅ tested | `approveDocument` |
| Durable queue, retries, dead-letter, recovery | ✅ tested | `queue.ts`, `worker.ts` |
| Reprocessing with traceable runs | ✅ tested | `attempt_of_run_id` |
| Evidence viewer with highlights | ✅ E2E | `/documents/[id]` |
| Operations: queue, workers, metrics | ✅ | `/queue`, `/api/health`, `metric_events` |
| Evaluation framework and dataset | ✅ measured | `/evaluation`, `benchmark/` |
| Cross-tenant isolation | ✅ tested (API + browser) | org scoping, 404 checks |
| Prompt-injection resistance | ✅ tested | prompt hardening + verification |
| Retention and purge | ✅ implemented (manual run) | `npm run retention` |
| Audit history | ✅ | `/audit` |

## 3. Architecture and major components

- **Runtime**: Next.js 16.4.6 (App Router, Node runtime) + React 19.2, TypeScript 5.9.
- **Persistence**: SQLite via `node:sqlite`, WAL, 26 application tables, foreign keys.
- **Storage**: content-addressed blobs on disk; page images in the same store.
- **Queue**: SQLite rows with leases, heartbeats, attempts, backoff, dead-letter, cancellation.
- **Worker**: embedded (default) or standalone; same queue.
- **PDF**: PDF.js 4.10 for positioned text; PDFium 3.0 (WASM) for rasterising; `@napi-rs/canvas` for PNG encoding.
- **OCR**: Tesseract.js 7 with local English traineddata.
- **Extraction**: deterministic rule provider (code default; forced by tests/E2E) and OpenAI-compatible adapter (OpenCode Go activated by this workspace's `.env`).
- **Validation**: Zod schema + independent business rules.
- **UI**: server components for reads, small client components for interaction; Tailwind 4.
- **Tests**: Vitest 3 + Playwright 1.56 (Chromium 141).
- **Evaluation**: 17 synthetic cases generated locally, executed through the real pipeline.

Detailed design: `docs/ARCHITECTURE.md`. Decisions: `docs/ADRS.md`.

## 4. Technology selections and rationale

| Choice | Why | Alternative rejected |
|---|---|---|
| Next.js monolith | One deployable, server-rendered review UI, API routes, Node runtime for native libs | Microservices (unjustified complexity) |
| Node 24 + `node:sqlite` | Zero infrastructure, real transactions, no native build | Postgres (no provisioned service), better-sqlite3 (native compile) |
| Filesystem blobs | Efficient for large PDFs, dedupe by hash, no DB bloat | BLOB columns, S3 (no credentials) |
| PDF.js for text | Accurate transforms/boxes, Apache-2.0 | MuPDF (AGPL) |
| PDFium for rendering | Reliable fonts in Node without a browser stack | PDF.js rendering (blank standard-font text in this environment) |
| Tesseract.js | Genuine offline OCR with word boxes | Cloud OCR (credentials/data handling) |
| Deterministic extractor default | Real, measurable extraction without credentials | Mock model (forbidden) |
| Zod | Strict runtime validation + typed schemas | Trusting model JSON |
| Tailwind | Fast, consistent UI without a component library | Heavy UI kit (unnecessary) |

## 5. Architecture decision records

Eleven ADRs are recorded in `docs/ADRS.md`: monolith, SQLite, durable queue, dual PDF engines, local OCR, rule extractor default, evidence-first immutable fields, approval gate, content-addressed storage, prompt-injection posture, embedded/standalone worker. Each includes alternatives and consequences.

## 6. Database and document lifecycle

- Documents have persistent identity and immutable versions. Approval is per version; new versions require fresh review.
- Identical content is deduplicated to the existing document (reported as `duplicate: true`). Explicit new versions are allowed only for different content.
- Duplicate invoice numbers within an organisation are detected across documents using the latest run per document.
- Every list of rows is org-scoped; composite indexes cover status, category, version, queue state and evidence lookups.
- Deletion is soft; a retention job hard-purges soft-deleted documents and unreferenced blobs.
- Fields store raw and normalised values separately. Corrections never overwrite the extracted record.

## 7. AI extraction architecture

`ExtractionProvider.extract()` receives the page text/layout and the selected schema. The heuristic provider:

1. Splits visual lines into columns using span gaps (critical for label/value layouts).
2. Matches multilingual label lexicons (EN/DE/FR/ES) for identifiers, dates, amounts, parties and terms.
3. Parses tables using header column anchors and row geometry; falls back to geometry-only rows.
4. Emits proposals with exact snippet + focus text + confidence.

The model adapter sends sanitised page text inside `<document_text>` markers with a system prompt that forbids following embedded instructions, requires exact quotes and allows abstention; it uses strict JSON schema output.

Both paths feed the same engine: path validation, normalisation, Zod re-validation, evidence association, persistence.

## 8. OCR architecture

- Page images are rendered at 2.4×; OCR runs only when the text layer is too short or absent.
- Tesseract produces words → spans → lines with normalised boxes and confidence.
- Each page records `pdf_text`, `ocr` or `empty`; evidence records `pdf_text`, `ocr` or `model_quote`.
- A 120 s timeout terminates a stuck OCR worker; a crashed worker is recreated.
- OCR is serialised per process to bound memory.
- English traineddata is local (no network); other languages require adding traineddata.

## 9. Evidence and provenance

Every extracted field has zero or more evidence rows. Verification happens against our own text layer: find the quote → derive page → slice the exact span range for a highlight box. Provider-claimed page numbers are compared but never trusted. Missing quotes become `unsupported` with no coordinates, a blocking validation error and no possibility of field approval without correction. Human corrections are stored as separate decisions with old/new values, reviewer, timestamp and reason. Approval snapshots include field values, evidence page/snippet/verification, validation outcomes and a SHA-256 hash.

## 10. Benchmark dataset

17 synthetic documents: clean digital invoices (baseline, unusual layout, German, multi-page, inconsistent totals, missing total, ambiguous date, duplicate pair, prompt injection), clean and degraded scans, receipt, purchase order, contract, registration form, and an unclassifiable memo. Ground truth is authored with each case. Degradation uses a seeded RNG, so the dataset hash is stable. Full table: `docs/EVALUATION.md`.

## 11. Actual evaluation metrics

Run `eval_8f437af06b7c5eb743ffae5d`, dataset `44eda313c2…`, provider `heuristic`, 17 cases, 21.4 s wall time:

| Metric | Result |
|---|---|
| Field exact / normalised accuracy | 97.06% / 97.06% |
| Precision / recall | 97.90% / 97.06% |
| Classification accuracy | 100% (16/16) |
| Abstention on unknown | correct |
| Evidence support rate | 99.58% |
| Unsupported extraction rate | 0% |
| Schema validation failure rate | 5.88% (ambiguous date, by design) |
| Expected rule detection | 100% (5/5) |
| Processing failures | 0% |
| Median / p95 latency | 341 ms / 3,316 ms |
| Cost | $0.00 (offline provider) |

A second run produced identical dataset hash and identical quality metrics. The single imperfect case is the deliberately degraded scan (50% field accuracy, garbled supplier, lost line item), which is reported as weak evidence.

**Live provider (OpenCode Go, `deepseek-v4.1-flash`).** Two full runs against the same dataset:
`eval_f8e2b5d3eeb17e7c7496398b` — 93.79% field accuracy, 100% precision, 97.38% evidence, 0 errors, median 14.8 s, p95 30.5 s;
`eval_66d770656af6d38e4aa509da` — 90.08% field accuracy, 100% precision, 96.45% evidence, 0 errors, median 8.3 s, p95 106.7 s.
Header fields were consistent; line-item recall varied (some invoices returned the full table, others none). Empty output is treated as abstention and produces blocking required-field errors, so it cannot be approved automatically. The workspace `.env` activates OpenCode Go; the deterministic extractor remains the benchmark leader and is used by tests for reproducibility.

## 12. Security threat model and findings

Full table in `docs/SECURITY.md`. Executed evidence:

- Fake PDF rejected: `{"ok":false,"error":"File content is not a recognised PDF, PNG or JPEG document"}`.
- MIME mismatch rejected: `Declared MIME type "image/png" does not match the file content ("application/pdf")`.
- Cross-tenant access: document page, file and page image return **404**; approval returns **404**.
- Prompt-injected invoice: total remains **1,785.00**, not 1.00; `SEC-INJECT-001` raised; document still requires review.
- Unsupported evidence field cannot be approved: API returns *"This value has no verifiable source evidence"*.
- Approval before required fields: HTTP **422** with blockers.
- Worker crash: lease reclaimed, stage retried, attempt log records the expiry.

Findings: no critical vulnerability was found in the implemented controls. Residual risks are documented (single-node storage, heuristic injection detection). Blob encryption, HMAC-signed approvals, TOTP MFA, durable DB-backed rate limits and scoped/expiring API keys are now implemented and tested.

## 13. Reliability and recovery

- A crashed worker does not lose a job: leases expire and are reclaimed; stage outputs are preserved.
- A permanently failing extraction produces a failed run/document, retains OCR pages and a failed `extraction_run` with the provider error.
- Retries back off 1 s → 3 s → 9 s (capped 60 s) and dead-letter after 3 attempts.
- Cancellation stops pending stages and marks a leased job for cancellation.
- Reprocessing creates a new run linked to the previous; nothing is silently replaced.
- Ingestion idempotency keys make retried API uploads safe.
- There is one known limitation: an approved document must be explicitly reopened before fields can change; this is enforced (409/422).

## 14. Automated test results

Command: `npm run test` → **11 files, 85 tests passed** (rerun 2026-12-20). Coverage includes normalisation, classification/abstention, schema strictness, business rules, evidence verification, injection screening, upload security, OCR (real Tesseract), pipeline integration, tenant isolation, review/approval, queue recovery/retry/dead-letter/cancellation, stale-lease and cancel-then-reclaim races, atomic approval, identity lifecycle and API-key scopes.

Command: `npm run test:e2e` → **3 Chromium tests passed** (production build; rerun 2026-12-11 on a loaded workstation took ~4.5 min including server start — E2E timeouts were raised to 600 s for slow machines, assertions unchanged): upload → auto-refresh → page image → evidence → field approval → blocked document approval → note in audit trail → cross-tenant 404; malicious upload rejection; mobile layout and navigation.

Command: `npm run build` → compiled successfully, TypeScript clean, 13 static pages generated.

## 15. Performance results and environment

Environment: Windows 11 workstation, Node 24.14.1, warm filesystem cache, embedded worker, 17-case benchmark.

| Measurement | Value |
|---|---|
| Digital invoice inspect + extract + validate | ~0.2–0.5 s |
| Scanned page OCR (2.4× render) | ~2–4 s |
| Full pipeline, median | 341 ms |
| Full pipeline, p95 | 3,316 ms |
| Benchmark wall time, 17 cases | 21.4 s |
| E2E upload → reviewable document | < 10 s including browser steps |

Bottlenecks are OCR and page rasterisation. PDFium initialisation inflates the first document of a process.

## 16. Known limitations

1. Single-node SQLite and filesystem storage; no horizontal scale-out.
2. `node:sqlite` experimental in Node 24.
3. The rule extractor is layout-specific and evaluated only on synthetic cases; real-world accuracy is unknown.
4. OCR ships English-only; other languages need traineddata.
5. Live model output varies across runs (line-item recall especially) and is slow (up to ~107 s p95); cost is not reported because no pricing is configured.
6. Blob encryption is implemented (AES-256-GCM, `DOC_INTEL_ENCRYPTION_KEY`); the SQLite file relies on volume encryption. Protect the key — losing it makes encrypted blobs unrecoverable.
7. TOTP MFA with recovery codes is built in; SSO/SCIM are not. Demo seeding refuses production and a bootstrap owner flow exists.
8. No external object storage adapter; backups are scripted (`npm run backup` + `backup:verify`).
9. Rate limiting is durable in SQLite (single-host contract); scale-out needs a shared store.
10. Approval snapshots are HMAC-signed when a signing key is configured; no external PKI non-repudiation.
11. No scheduled retention job out of the box (manual/cron).
12. No handwriting, stamps, signatures, rotation correction or complex multi-column contracts.

## 17. External providers and real integration status

| Provider | Status | Evidence |
|---|---|---|
| OCR (Tesseract.js) | ✅ executed locally | OCR tests, scanned benchmark cases |
| PDF text (PDF.js) | ✅ executed | all digital cases |
| Page rendering (PDFium) | ✅ executed | page images and OCR input |
| OpenAI-compatible model (OpenCode Go) | ✅ wired, executed, active in `.env`; quality variable | `OPENCODE_GO_API_KEY` (dedicated, not OpenAI), base `https://opencode.ai/inference/go/v1`, model `deepseek-v4.1-flash`, `x-opencode-session`, custom user agent. `npm run provider:check` passes. Two full benchmark runs: 93.79% and 90.08% field accuracy, 96–97% evidence support, 30.5–106.7 s p95. Line-item recall inconsistent; tests and E2E force the deterministic provider |
| Email/SSO/storage SaaS | not integrated | out of scope |

Data handling: the default configuration makes no external calls. If the live provider is enabled, only extracted page text is sent; that decision and its provider-side retention implications are the operator's responsibility.

## 18. Installation and deployment

```bash
npm ci
npm run seed
npm run build
DOC_INTEL_EMBEDDED_WORKER=false npm start
DOC_INTEL_EMBEDDED_WORKER=false npm run worker
```

Deployment notes: set `DOC_INTEL_COOKIE_SECURE=true` behind TLS; place `data/` on a local, backed-up volume; run one app and one-or-more workers against the same data directory; schedule retention; supervise workers (systemd/pm2/process manager). No Docker/Kubernetes is required or provided. Do not expose the filesystem storage or SQLite over the network.

## 19. Exact verification commands

```bash
npm run typecheck
npm run test
npm run test:e2e
npm run bench:generate
npm run bench:run
npm run smoke
npm run build
```

Observed outcomes in this workspace:

- `typecheck`: exit 0, no diagnostics.
- `test`: 85 passed (11 files; rerun 2026-12-20).
- `test:e2e`: 3 passed (Chromium).
- `bench:run`: 17 cases, 97.06% field accuracy, report at `benchmark/runs/eval_8f437af06b7c5eb743ffae5d.json`.
- `smoke`: five stages `done`, 22 fields, all evidence supported.
- `build`: success; route table printed; TypeScript clean.

Manual HTTP verification (observed):

```
POST /api/auth/login              200
POST /api/documents (valid)       201
POST /api/documents (fake PDF)    422  (per-file rejection)
GET  /documents/:id (same org)    200
GET  /documents/:id (other org)   404
GET  /api/documents/:id/file      200 application/pdf
GET  /api/documents/:id/pages/1/image 200 image/png
PATCH /api/fields/:id approve     200
POST /api/documents/:id approve   422 before gate, 200 after
GET  /api/documents/:id/export    200 after approval
```

## 20. Completed, incomplete and blocked requirements

**Completed and verified**

- Application starts; uploads persist; real pipeline runs; OCR and extraction are real implementations.
- Schema validation, evidence traceability, corrections, field/document approval, audit history.
- Durable job state, retries, dead-letter, crash recovery, cancellation, reprocessing.
- Cross-organisation access prevention (API and browser).
- Automated unit, integration, OCR, security and browser tests pass.
- Evaluation dataset, methodology, executed results and stored reports.
- Operational documentation and runbook.

**Implemented and verified (with caveats)**

- Live OpenCode Go extraction (dedicated `OPENCODE_GO_API_KEY`, session routing, structured output, evidence verification). Two full runs measured 93.79% and 90.08% field accuracy, 96–97% evidence support, 30.5–106.7 s p95; line-item recall varied. Details: `docs/EVALUATION.md`.
- Multi-language OCR (English data only; lexicon supports DE/FR/ES for digital text).
- Approval reopening (implemented; covered by integration tests for revocation, edit guard and re-approval snapshot).
- Approval-state guards: `request_changes`/reject and reprocess refuse terminal document states they would corrupt (approved until reopened; deleted).
- Retention purge (implemented and manually runnable; no scheduler).

**Blocked by environment**

- Representative real-world LLM evaluation and production cost measurement (live runs were executed on the synthetic set only; no production traffic or cost data).
- A truly representative real-world document corpus (confidentiality/consent; prohibited from fabricating results).
- Cloud object storage and Postgres migration (no provisioned services).

**Deliberately out of scope**

- SSO/SCIM, email, workflow designer, handwriting/signature extraction, Kubernetes deployment, mobile apps. (TOTP MFA is implemented — see SECURITY.md.)

## Closing assessment

The platform demonstrates controlled, measurable, auditable AI-assisted document processing rather than an OCR wrapper. The strongest properties are evidence-first extraction, the separation of structural/business/human statuses, the approval gate, and a durable queue that survives failure. The weakest properties are the single-node storage model, the rule extractor's generalisation, and the live model's variable line-item recall and latency — all stated plainly here and in the UI.
