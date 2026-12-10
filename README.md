# Document Intelligence System

A document processing, extraction and verification platform. Unstructured business documents become structured records **with source evidence, independent validation and human approval** — not model output trusted by default.

Built as a single deployable Next.js application with a durable SQLite-backed job queue, a local OCR/layout stack, a deterministic extraction engine (plus an optional live-model adapter), and a review workspace that refuses to approve unsupported values.

---

## What it does

- **Ingest** PDF, PNG and JPEG by upload, batch upload or authenticated API. Bytes are sniffed (never the filename), structurally parsed, hashed and stored privately.
- **Deduplicate** identical content by SHA-256; explicit new versions are preserved with full history.
- **Classify** into invoice, receipt, purchase order, contract, registration form or `unknown`. The classifier abstains when evidence is weak or split.
- **Read** documents with a positioned text layer (PDF.js) and rasterise pages with PDFium. Pages without a text layer are OCR'd locally with Tesseract (WASM). The source of every page's text is recorded.
- **Extract** with a deterministic rule engine (default, offline) or an OpenAI-compatible structured-output adapter. Output is constrained by strict Zod schemas.
- **Trace** every field to a page, a verified quote and a bounding box. A quote that cannot be found is reported as unsupported, never as verified.
- **Validate** with rules independent of extraction: required fields, totals reconciliation, line math, date order, duplicates, evidence support, OCR quality and prompt-injection indicators.
- **Review** in a purpose-built workspace: page viewer with evidence highlights, field-level approve/correct/reject, ordered review workflow, document approval gate and immutable approval snapshots.
- **Operate** through a durable lease-based queue with retries, backoff, dead-letter handling, crash recovery, cancellation and reprocessing.
- **Measure** extraction quality with a reproducible synthetic benchmark (17 cases) executed through the real pipeline.

## Quick start

Requirements: **Node.js 24.x** (the application uses the built-in `node:sqlite`) and npm.

```bash
npm install
npm run seed          # migrations + organisations, users, schemas, categories
npm run demo:seed     # optional: clearly-labelled synthetic demo documents
npm run dev           # http://localhost:3000
```

The embedded worker starts with the app unless `DOC_INTEL_EMBEDDED_WORKER=false`.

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
| `npm run backup` | Consistent SQLite backup + blob copy with a manifest |
| `npm run release:check` | Fail if `.env`, the runtime DB, blobs or logs would ship |
| `npm run ocr:data` | Download local Tesseract language data (first run on a fresh checkout) |
| `npm run smoke` | Run one synthetic document through the pipeline and print every stage |
| `npm run typecheck` | TypeScript check |

## Deployment

Single-host production (recommended for this codebase today):

```bash
cp .env.example .env   # then set real secrets
npm ci
npm run build
BOOTSTRAP_OWNER_EMAIL=owner@example.com \
BOOTSTRAP_OWNER_PASSWORD='...' \
npm run bootstrap:admin
DOC_INTEL_EMBEDDED_WORKER=false npm start
DOC_INTEL_EMBEDDED_WORKER=false npm run worker
```

Container deployment (app + standalone worker, shared volume):

```bash
OPENCODE_GO_API_KEY=... docker compose up -d --build
docker compose exec app npm run bootstrap:admin   # with BOOTSTRAP_OWNER_* set
curl http://localhost:3000/api/health/live
```

Production defaults: secure cookies (HTTPS required), HSTS, 30-minute idle session timeout, durable login lockout (8 failures / 15 min), scoped API keys (`ingest`, `read`, `review`), CSV formula neutralisation, generic 500 errors with a correlation id, and an unauthenticated `/api/health/live` probe.

The database remains SQLite on local disk. For a multi-instance deployment, migrate to Postgres + object storage first (`docs/OPERATIONS.md` has the path). Back up with `npm run backup` before upgrades.

## Configuration

See `.env.example`. Important variables:

- `DOC_INTEL_DATA_DIR` (default `data`) — SQLite database, content-addressed blobs, page images.
- `DOC_INTEL_EMBEDDED_WORKER` (default `true`) — set `false` and run `npm run worker` for process separation.
- `DOC_INTEL_EXTRACTION_PROVIDER` (`heuristic` | `opencode-go` | `openai`).
- `OPENCODE_GO_API_KEY`, `OPENCODE_GO_BASE_URL`, `OPENCODE_GO_MODEL` — dedicated OpenCode Go credentials, separate from OpenAI.
- `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` — optional separate OpenAI-compatible provider.
- `DOC_INTEL_COOKIE_SECURE=true` when serving over HTTPS.
- `DOC_INTEL_OCR_LANGS` (default `eng`) — additional Tesseract traineddata must be placed in `data/tessdata`.

### OpenCode Go (live provider)

`.env` contains a dedicated OpenCode Go block (no OpenAI variables are used for it):

```
OPENCODE_GO_BASE_URL=https://opencode.ai/inference/go/v1
OPENCODE_GO_API_KEY=oc_…
OPENCODE_GO_MODEL=deepseek-v4.1-flash
OPENCODE_GO_SESSION_HEADER=x-opencode-session
OPENCODE_GO_USER_AGENT=document-intelligence-system/1.0
```

The adapter sends a stable `x-opencode-session` per pipeline run and identifies itself with a custom user agent. `npm run provider:check` verifies the endpoint, model availability and a real structured extraction call; it now passes (35 models, structured call HTTP 200).

The live provider was evaluated over the full 17-case benchmark: **93.8% / 90.1% field accuracy across two runs**, 100% precision, 96–97% evidence support, 15–107 s p95 latency (see `docs/EVALUATION.md`). The workspace `.env` activates `opencode-go`; automated tests and browser E2E use the deterministic provider for reproducibility. Switch providers with one variable:

```bash
# .env
DOC_INTEL_EXTRACTION_PROVIDER=heuristic   # deterministic, offline, fastest
# or
DOC_INTEL_EXTRACTION_PROVIDER=opencode-go
```

> Note: OpenCode Go is documented for OpenCode and coding-agent traffic. Using it for document extraction may fall outside its intended use; assess the provider terms or use a general-purpose OpenAI-compatible endpoint instead.

## Deployment

Single-host production (recommended for this codebase today):

```bash
cp .env.example .env   # then set real secrets
npm ci
npm run build
BOOTSTRAP_OWNER_EMAIL=owner@example.com \
BOOTSTRAP_OWNER_PASSWORD='...' \
npm run bootstrap:admin
DOC_INTEL_EMBEDDED_WORKER=false npm start
DOC_INTEL_EMBEDDED_WORKER=false npm run worker
```

Container deployment (app + standalone worker, shared volume):

```bash
OPENCODE_GO_API_KEY=... docker compose up -d --build
docker compose exec app npm run bootstrap:admin   # with BOOTSTRAP_OWNER_* set
curl http://localhost:3000/api/health/live
```

Production defaults: secure cookies (HTTPS required), HSTS, 30-minute idle session timeout, durable login lockout (8 failures / 15 min), scoped API keys (`ingest`, `read`, `review`), CSV formula neutralisation, generic 500 errors with a correlation id, and an unauthenticated `/api/health/live` probe.

The database remains SQLite on local disk. For a multi-instance deployment, migrate to Postgres + object storage first (`docs/OPERATIONS.md` has the path). Back up with `npm run backup` before upgrades.

## Verification in one minute

```bash
npm run typecheck
npm run test            # 78 tests, 11 files
npm run test:e2e        # 3 browser tests (builds first)
npm run bench:run       # prints measured metrics, writes benchmark/runs/<id>.json
npm run release:check
```

Current results (actual executed runs, synthetic dataset, offline provider): field accuracy **97.06%**, precision **97.90%**, recall **97.06%**, evidence support **99.58%**, classification **100%**, unsupported extractions **0%**. Live OpenCode Go: **90–94%** field accuracy, 96–97% evidence, 15–107 s p95 latency. Full methodology and caveats: [docs/EVALUATION.md](docs/EVALUATION.md).

## Documentation

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, domain model, pipeline, queue, security boundaries |
| [docs/ADRS.md](docs/ADRS.md) | Architecture decision records with alternatives and consequences |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, adversarial test coverage, residual risks |
| [docs/EVALUATION.md](docs/EVALUATION.md) | Benchmark dataset, metric definitions, actual results, limitations |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Runbook: recovery, worker separation, retention, scaling limits |
| [docs/ENGINEERING_REPORT.md](docs/ENGINEERING_REPORT.md) | The full evidence-based engineering report (20 sections) |
| [SUMMARY.md](SUMMARY.md) | What was built, how, and the procedures followed |

## Honest limitations

- Single-node architecture: SQLite (WAL) and the local filesystem. It does not horizontally scale; the queue is designed for one node with one or more workers on shared storage.
- `node:sqlite` is still flagged experimental by Node 24; pin the runtime.
- The default extractor is a deterministic rule engine tuned to common business layouts, not a general-purpose model. Its measured accuracy applies to this synthetic dataset only.
- OCR ships with English language data. German/French/Spanish label lexicons work for digital text; OCR in those languages requires adding traineddata.
- The live model adapter is implemented, schema-constrained and was executed against OpenCode Go with a dedicated `OPENCODE_GO_API_KEY`: two full benchmark runs measured **93.79% and 90.08%** field accuracy, 96–97% evidence support and 8–107 s p95. Line-item recall is inconsistent, so the deterministic extractor remains the safer choice for offline work and is used by tests; this workspace `.env` nonetheless activates OpenCode Go.
- Data is not encrypted at rest by the application; rely on OS/disk encryption and filesystem permissions.
- Approvals are hash-snapshotted, not cryptographically signed by an external trust anchor.
- No SSO/SCIM, email delivery or external object storage adapter yet.

## Licence and synthetic data

All sample documents and credentials are generated for this project. Do not upload personal or customer documents to a live model provider without an approved data-handling decision.
