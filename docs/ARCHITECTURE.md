# Architecture

## 1. Shape of the system

A single Next.js 16 application (App Router, Node.js runtime) provides UI, API and ingestion. A separate worker process — embedded by default, or run standalone with `npm run worker` — executes pipeline stages. Both share:

- a SQLite database (`node:sqlite`, WAL mode) at `data/docintel.db`;
- a content-addressed blob store at `data/blobs/<sha256 prefix>/<sha256>`;
- rendered page images, stored in the same blob store with `kind=page_image`.

```
┌──────────────────────────── Browser ────────────────────────────┐
│  Overview · Library · Upload · Document review · Queue · Eval   │
└───────────────────────────────┬─────────────────────────────────┘
                                │ cookie session / API key
┌───────────────────────────────▼─────────────────────────────────┐
│ Next.js server (Node runtime)                                   │
│  Route handlers: auth, documents, fields, review, export, v1    │
│  Server components: query the domain layer directly             │
│  Auth: scrypt + opaque session tokens · RBAC · org scoping      │
└──────────────┬───────────────────────────────────┬──────────────┘
               │                                   │
       ┌───────▼────────┐                 ┌────────▼─────────┐
       │ SQLite (WAL)   │                 │ Blob store       │
       │ 26 tables      │                 │ originals+pages  │
       └───────┬────────┘                 └────────┬─────────┘
               │                                   │
       ┌───────▼───────────────────────────────────▼─────────┐
       │ Worker (embedded or standalone)                     │
       │  claim → lease → heartbeat → stage → complete/fail  │
       │  inspect → classify → extract → validate → finalize │
       └───────┬───────────────────────────────┬─────────────┘
               │                               │
     ┌─────────▼──────────┐         ┌──────────▼───────────────┐
     │ PDF.js (text+boxes)│         │ PDFium (rasterise pages) │
     │ Tesseract (OCR)    │         │ Rule/model extraction    │
     └────────────────────┘         └──────────────────────────┘
```

No Docker or Kubernetes is used: the product is one web process plus optional workers on shared storage. Containerising this would add operational surface without solving a problem present at this scale. There is no n8n; orchestration is native application code.

## 2. Domain model

| Table | Responsibility |
|---|---|
| `orgs`, `users`, `sessions` | Tenancy, accounts, hashed session tokens |
| `blobs` | Content-addressed binary storage (ref-counted) |
| `documents` | Persistent identity, lifecycle status, current version, category, approval |
| `document_versions` | Immutable versions with SHA-256, MIME, page count, text source |
| `pages` | Page geometry, text, positioned lines (`lines_json`), OCR confidence, page image |
| `pipeline_runs` | One processing run per version; provider/schema frozen; link to previous run |
| `jobs`, `job_attempts` | Durable stage queue with leases, attempts, errors |
| `extraction_schemas`, `document_categories` | Versioned schemas and category mapping |
| `extraction_runs` | Provider call record: raw response, parsed values, diagnostics, latency, cost |
| `extracted_fields` | Original extracted value (immutable), statuses, confidence, method |
| `field_evidence` | Page number, snippet, bounding box, verification flag, source kind |
| `validation_results` | Rule code, severity, field path, message, pass/fail |
| `review_decisions` | Append-only human actions with old/new values and reasons |
| `approvals` | Approval snapshot JSON + SHA-256 hash, revocable |
| `audit_events` | Append-only operational/security trail (no document text) |
| `metric_events` | Durations, failures, evidence counts |
| `evaluation_runs`, `evaluation_cases` | Benchmark executions and per-case comparisons |
| `api_keys`, `idempotency_keys`, `org_settings`, `workers` | Integration, idempotent ingestion, policy, worker health |

Large binaries are never stored in relational tables. Text (page text, JSON lines, snippets) is stored in SQLite because it is queried and rendered by the review UI; the original file remains the authority.

## 3. Document lifecycle

```
upload → validate (sniff/structure/size/hash) → register document + version
      → enqueue run → inspect (text + raster + OCR fallback)
      → classify → extract (schema-constrained + evidence association)
      → validate (structure, evidence, business rules)
      → finalize → needs_review
      → human review (approve/correct/reject fields)
      → approve document (snapshot hash) → export
      → optional reprocess (new run linked to previous) or new version
```

Statuses are deliberately separate:

1. **Extracted** — a value exists (`status=extracted`).
2. **Structurally valid** — the normalised value matches the schema type (`validation_status`).
3. **Business-rule valid** — no blocking `validation_results` remain.
4. **Evidence supported** — the quote was found in our text layer (`evidence_status=supported`).
5. **Human reviewed** — a reviewer approved/rejected/corrected the field.
6. **Approved** — all required fields approved, no open errors, snapshot written.

Approval cannot be reached directly from extraction. The server recomputes readiness on every request.

## 4. Pipeline and queue

Stages are rows, not in-memory tasks:

- Each stage job has a unique idempotency key `${runId}:${stage}`; re-enqueue is a no-op.
- Claiming a job increments `attempts` and stores `worker_id`, `lease_until`, `started_at` inside a `BEGIN IMMEDIATE` transaction.
- The worker heartbeats the lease every 10 s while running (OCR/model calls can be slow).
- On success, the stage writes its outputs and enqueues exactly one next stage. If the process dies before completion, the lease expires and another worker reclaims the stage.
- Failures retry with exponential backoff (1 s, 3 s, 9 s, capped at 60 s) up to 3 attempts, then become `dead`, the run fails and the document is marked failed. Completed stages are never re-executed.
- OCR/accepted file bytes persist independently of extraction failure. A failed extraction cannot destroy a successful OCR result.
- Cancellation marks pending jobs canceled and requests cancellation for a leased job.
- Reprocessing creates a new `pipeline_run` with `attempt_of_run_id`; previous fields, evidence, validations and approvals remain queryable.

Ingestion idempotency (`Idempotency-Key`) is stored per organisation and returns the original result for the same payload.

## 5. OCR and layout

- **Text and coordinates**: PDF.js extracts text items with transforms, grouped into lines and spans. Coordinates are normalised to 0–1 page space, so overlays scale with any zoom.
- **Rasterisation**: PDFium (WASM) renders pages at 2.4×, because PDF.js rendering in Node needs a browser font stack. Rendered PNGs are stored as page images for the viewer and OCR.
- **OCR**: Tesseract.js (LSTM, WASM) runs only on pages whose text layer is shorter than a usable threshold (or on images). Language data is local (`data/tessdata`), so OCR does not require network access. A page records `pdf_text` vs `ocr` and an OCR confidence; evidence inherits that provenance.
- **Bounding boxes for evidence**: a quote is located in the page text, then sliced span-by-span to produce a precise highlight box. If the quote is not found, no box or page is fabricated.

## 6. Extraction

Two providers behind one interface (`ExtractionProvider`):

- `heuristic` (code default when `DOC_INTEL_EXTRACTION_PROVIDER` is unset; forced by tests/E2E) — deterministic, offline. Label lexicons in English, German, French and Spanish; column splitting from span geometry; table parsing from header anchors; issuer/merchant fallbacks. This is a real extractor, not a mock, and is the provider behind the offline benchmark numbers.
- `openai` / `opencode-go` — OpenAI-compatible chat completions with strict JSON-schema response format. The system prompt treats document text as untrusted data, forbids tool use, requires exact evidence quotes and allows abstention. **Verified live** against OpenCode Go with a dedicated `OPENCODE_GO_API_KEY` (two full benchmark runs: 93.79% and 90.08% field accuracy; p95 30.5–106.7 s); this workspace's `.env` activates it via `DOC_INTEL_EXTRACTION_PROVIDER=opencode-go`. Without credentials a run records a clear configuration error and dead-letters after retries.

Provider output is never trusted as a value:

1. Field paths are checked against the schema; unknown paths are dropped and recorded.
2. Values are normalised per type; the raw and normalised forms are stored separately.
3. The assembled object is validated with Zod (defence in depth).
4. Each evidence quote is verified against our own text layer; page numbers come from us, not the provider.
5. Business rules run in a separate pass.

## 7. Evidence and review

For each field the system stores page, snippet, bbox, source kind (`pdf_text`/`ocr`/`model_quote`), verification flag and method. The reviewer sees the page, the highlighted box and the quote. Verification is locale-aware and token-aware: numbers must match as a complete token with the same sign, decimal scale and grouping, so a prefix or suffix such as `100` inside `100.50`, `-100.00`, `1,100` or `1 100` is not accepted as support.

- Original extraction values are immutable. Corrections are separate `review_decisions` rows (`old_value` → `new_value` + reason). The UI shows both.
- Approving a field requires a value, no structural invalidity, and supported evidence (or a human correction). Weak evidence requires an acknowledgement note.
- Document approval requires every required field approved, no rejected required field, no unsupported evidence, and zero open error rules. A snapshot (fields, evidence references, validation summary, reviewer, run, version) is hashed and stored.
- Reopening revokes the approval and returns the document to review. Approved documents reject field decisions and `request_changes`/`reject` actions until explicitly reopened; soft-deleted documents reject review and reprocess mutations.

## 8. API surface

Session-authenticated (UI):

```
POST   /api/auth/login | /api/auth/logout
POST   /api/documents                     multipart batch upload
POST   /api/documents/bulk                reprocess/delete selected (role checked)
GET    /api/documents/:id/file            original bytes (org + document check)
GET    /api/documents/:id/pages/:n/image  rendered page PNG
POST   /api/documents/:id                 approve | request_changes | reject | reopen | note | reprocess | cancel
DELETE /api/documents/:id                 soft delete (admin)
GET    /api/documents/:id/export?format=json|csv   approved only
PATCH  /api/fields/:id                    approve | correct | reject
GET    /api/health                        queue, workers, provider health
POST   /api/evaluation/run                execute benchmark (admin)
POST   /api/queue/reclaim                 recover expired leases (admin)
```

API-key authenticated (`Authorization: Bearer di_...`):

```
POST /api/v1/documents                   raw body + X-Filename, or multipart
GET  /api/v1/documents                   list
GET  /api/v1/documents/:id               document + fields + evidence + validations
POST /api/v1/documents/:id/reprocess     new traceable run
```

All mutations validate JSON bodies, enforce role checks server-side and check `Origin` for cookie-authenticated requests. Errors use `{ error: { code, message, details } }`.

## 9. Security boundaries

- Uploaded bytes: untrusted, sniffed, parsed under limits, never executed.
- Document text: untrusted data to the extractor; delimited, schema-constrained, evidence-verified.
- Model output: untrusted structured data, never actions.
- Human decisions: authoritative for approval, but logged and reversible only through explicit reopening.
- Tenant boundary: enforced in every query and file route, covered by tests and browser tests.

## 10. Scaling and known constraints

- SQLite serialises writes. The design is appropriate for a single node with multiple workers on shared storage; Postgres plus object storage would be the next step for horizontal scale.
- `node:sqlite` is experimental in Node 24; the runtime is pinned in documentation.
- OCR is CPU-bound and serialised per worker process. Multiple standalone workers can share the queue.
- Rate limiting is in-memory per process and resets on restart.
