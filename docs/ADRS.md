# Architecture Decision Records

Each record states the decision, the alternatives considered, and the consequences. Trade-offs are deliberately explicit.

---

## ADR-001 — Modular monolith on Next.js instead of microservices

**Status:** accepted.

**Context.** The assignment requires ingestion, processing, review, evaluation and operations, but forbids complexity without justification.

**Decision.** One Next.js application serves UI and API; the pipeline runs as a worker process (embedded by default, standalone optional). Domain logic lives in `src/lib` behind explicit modules.

**Alternatives.** Separate UI/API/worker services with a message broker; serverless functions per stage.

**Consequences.** One deployment, one database, simple local development. Scaling is vertical plus additional workers, not per-service. Module boundaries are enforced by code review, not network contracts.

---

## ADR-002 — SQLite (`node:sqlite`) with WAL instead of PostgreSQL

**Status:** accepted for this deployment, with a documented migration path.

**Context.** The environment provides Node 24 (built-in SQLite) and no external database. The acceptance criteria require durable job state and transactional consistency, not horizontal scale.

**Decision.** Use `node:sqlite` (`DatabaseSync`) with WAL, foreign keys and `busy_timeout`. All timestamps are ISO-8601 UTC text; IDs are prefixed random hex.

**Alternatives.** Postgres/Marketplace database (requires a provisioned service and credentials); Prisma/Drizzle (extra layer over the same SQLite).

**Consequences.** Zero infrastructure, transactional claims, real crash-recovery semantics. Single-writer limits write throughput; `node:sqlite` is experimental and the API may change; no streaming backups. Migration to Postgres means porting SQL and the queue's `BEGIN IMMEDIATE` claim.

---

## ADR-003 — Durable stage jobs with leases instead of in-process promises

**Status:** accepted.

**Context.** OCR and model calls are slow and can crash the process. A document must not become permanently stuck, and expensive work must not be repeated.

**Decision.** Persist one job per stage. Claim inside an immediate transaction, increment attempts, set a lease and heartbeat. Reclaim expired leases. Retry with backoff; dead-letter after 3 attempts. Enqueue the next stage only after success; unique idempotency keys prevent duplicates.

**Alternatives.** BullMQ/Redis (new infrastructure), in-memory queue (data loss on restart), one long job per document (no partial progress).

**Consequences.** Crash recovery and observability come for free; the queue is inspectable via SQL and the UI. Claim throughput is limited by SQLite writes. Stage retries re-execute only the failed stage.

---

## ADR-004 — PDF.js for text geometry and PDFium for rasterisation

**Status:** accepted.

**Context.** Evidence highlighting needs accurate text coordinates. The viewer and OCR need reliable page images. PDF.js rendered blank text in Node because standard fonts require a browser font stack; a browser-side viewer would add a large client dependency.

**Decision.** PDF.js (legacy Node build, `isEvalSupported:false`) extracts text and transforms. PDFium (WASM, `@hyzyla/pdfium`) rasterises pages; `@napi-rs/canvas` encodes PNG. The client displays server-rendered page images with percentage overlays.

**Alternatives.** MuPDF (AGPL licensing concern); client-side PDF.js rendering (heavier client, font issues); `pdf-to-img` (still needs a canvas backend).

**Consequences.** Two parsers to maintain, but each is used where it is reliable. The viewer is simple, works for scanned pages identically, and needs no PDF JavaScript. Page images add storage and rendering cost.

---

## ADR-005 — Local Tesseract OCR, never claiming PDF text extraction is OCR

**Status:** accepted.

**Context.** Documents may be born-digital, scanned or mixed. The assignment explicitly forbids pretending a PDF text extractor performs OCR.

**Decision.** Tesseract.js with locally cached English traineddata. OCR runs per page only when the PDF text layer is unusable, or for image uploads. Each page records `pdf_text`, `ocr` or `empty` plus OCR confidence; evidence records the same source kind.

**Alternatives.** Cloud OCR (credentials, data handling), system Tesseract (native install), no OCR (fails the requirement).

**Consequences.** Genuine OCR offline with word-level coordinates; performance is CPU-bound (~2–4 s/page). Additional languages need traineddata; OCR quality on degraded scans is honestly limited and measured.

---

## ADR-006 — Deterministic rule extractor as the default provider

**Status:** accepted.

**Context.** No model credentials exist. The system must still perform real extraction and produce measurable results rather than mocked responses.

**Decision.** Ship a deterministic extractor that reads positioned text, uses multilingual label lexicons, splits columns by span geometry and parses tables from header anchors. Keep the live-model adapter behind the same interface. Provider and model are frozen on each pipeline run for reproducibility.

**Alternatives.** Ship only a model adapter (unverifiable without credentials); fake a model (forbidden); use an LLM mock (not evidence of accuracy).

**Consequences.** The benchmark measures a real implementation. Accuracy is layout-dependent (97% on the synthetic set, 50% on the deliberately degraded scan). The adapter's live behaviour remains unverified and is labelled as such.

**Update (2026-12-11).** A dedicated OpenCode Go key (`OPENCODE_GO_API_KEY`) was provisioned and the adapter executed end-to-end: two full benchmark runs measured 93.79% and 90.08% field accuracy (p95 30.5–106.7 s; line-item recall inconsistent). The deterministic extractor remains the code default and the test/E2E provider; this workspace's `.env` activates `opencode-go`.

---

## ADR-007 — Evidence-first schema with raw/normalised values and immutable extraction

**Status:** accepted.

**Context.** AI output must never become trusted data merely because it parsed. Reviewers must see and correct values without destroying provenance.

**Decision.** Store the raw value, normalised value and per-field evidence. Flag evidence as `supported`, `weak`, `unsupported` or `none` after verifying the quote in our own text layer. Corrections are append-only `review_decisions`; the extracted field row is never overwritten.

**Alternatives.** Overwrite values on correction (loses provenance); trust model-reported page numbers (fabrication risk); skip evidence (fails the product mission).

**Consequences.** More rows and UI complexity; approval requires evidence or a human correction. Weak OCR evidence requires an explicit acknowledgement note.

---

## ADR-008 — Human approval gate with immutable snapshot hash

**Status:** accepted.

**Context.** Statuses (extracted, structurally valid, rule-valid, evidence-supported, reviewed, approved) are not interchangeable.

**Decision.** Enforce approval server-side: required fields approved, no rejected required fields, no unsupported evidence, no open errors. Write an approval snapshot with a SHA-256 hash and reviewer identity; reopening revokes it. Exports are allowed only for approved documents.

**Alternatives.** Auto-approve high-confidence extractions (violates the mission); UI-only enforcement (bypassable); external signing service (no infrastructure).

**Consequences.** Reviewers must do real work; approval is auditable and reproducible. The hash proves integrity of the stored snapshot but is not a third-party signature.

---

## ADR-009 — Content-addressed filesystem blobs instead of database binaries

**Status:** accepted.

**Context.** PDFs and page images are large; SQLite is poor at large binary blobs.

**Decision.** Store bytes by SHA-256 under `data/blobs/<prefix>/<hash>` with ref-counting. Deduplicate identical content. Access only through authorised routes that resolve document → version → blob with an org check. Storage is never served statically.

**Alternatives.** BLOB columns (bloat, vacuum pain), S3 (no credentials; adapter not implemented), base64 in JSON (wasteful).

**Consequences.** Efficient dedupe and streaming; requires filesystem permissions and backups; multi-node requires shared storage. No encryption at rest from the app.

**Update.** Encryption at rest was added later (AES-256-GCM blob envelopes, `npm run encrypt:blobs` migration; see `docs/SECURITY.md`). The SQLite file itself still relies on volume/filesystem protection.

---

## ADR-010 — Prompt injection treated as data, not as a filter problem

**Status:** accepted.

**Context.** Uploaded documents are adversarial input. Prompt injection can target an extractor even when the model is only asked for JSON.

**Decision.** Delimit and sanitise document text in prompts; grant the model no tools; constrain output to a strict schema; verify every quote; detect injection indicators for reviewer warning and audit; keep human approval mandatory. Tests assert that injected instructions do not change values, classifications or approval state.

**Alternatives.** Regex-only filtering of documents (easily bypassed, loses legitimate text); refusing any document containing suspicious words (false positives); relying on model instruction hierarchy alone (insufficient).

**Consequences.** Defense in depth rather than a single control. Detection is heuristic and labelled as such; the primary boundary is that model output is inert data and approval is human.

---

## ADR-011 — Embedded worker by default, standalone for production-like operation

**Status:** accepted.

**Context.** A reviewer must be able to run the app with one command, but the architecture must demonstrate worker separation and crash recovery.

**Decision.** Start the worker from Next.js instrumentation unless disabled. Provide `npm run worker` and `DOC_INTEL_EMBEDDED_WORKER=false`. Both use the same queue.

**Alternatives.** Always run two processes (worse onboarding), always embedded (no separation), external orchestrator (unnecessary).

**Consequences.** One-command demo; production-like operation available. Multiple embedded workers must not run against the same DB accidentally in dev; the queue is safe but duplicate processing is wasteful.
