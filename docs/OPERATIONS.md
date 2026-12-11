# Operations runbook

## 1. Prerequisites and first run

```bash
node --version          # 24.x required (node:sqlite)
npm install
npm run seed            # DEVELOPMENT ONLY: demo orgs/users/schemas (refused in production)
npm run demo:seed       # optional synthetic documents
npm run dev             # embedded worker, http://localhost:3000
```

Production first boot (no demo accounts):

```bash
npm run build
BOOTSTRAP_OWNER_EMAIL=owner@example.com \
BOOTSTRAP_OWNER_PASSWORD='choose-a-strong-secret' \
npm run bootstrap:admin
DOC_INTEL_EMBEDDED_WORKER=false npm start
DOC_INTEL_EMBEDDED_WORKER=false npm run worker
```

Docker: `OPENCODE_GO_API_KEY=... docker compose up -d --build`, then bootstrap inside the app container. Set `DOC_INTEL_COOKIE_SECURE=true` and serve HTTPS; `HSTS`, a 30-minute idle timeout and durable login lockout are on by default.

Both processes must point at the same `DOC_INTEL_DATA_DIR` and database file. Never run two independent databases against one blob directory.

## 2. Health checks

- `GET /api/health/live` — unauthenticated liveness probe (database ping) for containers/load balancers.
- `GET /api/health` — queue depth, worker heartbeats, provider failures in 24 h, uptime (session + admin for worker details).
- UI `/queue` — pending/leased/dead counts, per-job attempts and errors, worker table.
- `GET /login` — process liveness without touching the database.

Healthy signals: pending depth stable, leases respected, no dead jobs, worker heartbeat within the last 30 s, provider failures 0.

## 3. Queue triage

| Symptom | Diagnosis | Action |
|---|---|---|
| Pending jobs not moving | No worker running | Start `npm run worker` or enable the embedded worker; check `/queue` workers |
| Job `leased` far past lease | Worker crashed or was killed | Wait for lease expiry, or admin "Recover stale leases" / `POST /api/queue/reclaim` |
| Job `dead` | Retry budget exhausted | Read `last_error` and attempt history; fix the cause (e.g. provider config, corrupt file); reprocess |
| Run `failed`, document `failed` | Stage gave up | OCR pages remain; use "Reprocessing" after fixing the cause |
| Document stuck in `processing` with no jobs | Should not occur; investigate | Check pipeline_runs/jobs; reclaim leases; reprocess |
| Duplicate invoice error | Same number + supplier already exists | Review both documents; correct or reject; approval stays blocked until resolved |

All queue operations are idempotent per run+stage; retrying a successful stage is safe but unnecessary.

## 4. Worker crash testing (manual)

1. Upload a document and stop the worker while a stage is leased (Ctrl+C on `npm run worker`).
2. Observe `/queue`: job remains `leased` until `lease_until` passes.
3. Start a worker (or press "Recover stale leases").
4. The job returns to `pending`, attempts increment, attempt history records "Worker lease expired…". If the run was canceled, the job is marked `canceled` instead of being resurrected.
5. The stage completes; downstream stages continue.

Automated equivalents: `tests/queue.integration.test.ts` ("leases a job, survives a worker crash…").

## 5. Provider failure behaviour

- `heuristic` is offline and deterministic; the only expected failures are parser/OCR errors.
- `opencode-go` without `OPENCODE_GO_API_KEY` records a failed `extraction_run` with a clear configuration error and retries up to 3 times before dead-lettering. OCR/classification results are preserved.
- With a valid Go key, live extraction works but is slower (measured p95 30.5–106.7 s across two benchmark runs). Empty or incomplete model output is recorded as abstention/validation errors, never auto-approved.
- With a Go key lacking entitlement, the provider returns **403 EntitlementError**; the run fails after retries with that provider message recorded. Run `npm run provider:check` before switching the provider.
- Unknown provider keys are rejected when reprocessing.
- Provider failures are counted in `/api/health` and the Overview.

## 6. Blocked document recovery

1. Open the document → **Validation** tab to see exact rule codes and field paths.
2. Correct the field (reason required) or reject an optional field.
3. Validation re-runs automatically; open errors disappear.
4. Approve remaining required fields.
5. Approve the document → snapshot hash is displayed.

If a live provider was misconfigured, fix env vars, restart processes, then **Reprocess** the document. A new run is created; the previous one remains in history.

## 7. Reprocessing and new versions

- **Reprocess**: new `pipeline_run` (`attempt_of_run_id` points to the previous), new extraction result, previous fields/evidence remain available. Document status returns to processing.
- **New version**: upload with `newVersionOf` (UI: "Upload as new version of") or `X-New-Version-Of` on the API. Identical content is refused. Approval is not inherited.
- Approvals are revoked on explicit "Reopen review", on reprocessing, and when a new version supersedes an approved document. A partial unique index guarantees at most one active approval per version.

## 8. Backup and restore

Consistent backup requires the database and blobs together:

```bash
npm run backup                    # writes backups/<timestamp>/{docintel.db,blobs,manifest.json}
```

Stop writers (server + worker) first, or accept that `sqlite3 .backup` takes a consistent database snapshot while blob copy runs on a quiesced upload path.

Restore by stopping writers, replacing `data/docintel.db` with the backup, replacing `data/blobs`, then verifying `/api/health/live` and one document preview (page image + evidence) before reopening traffic. Content-addressed files are referenced by hash, so a partial restore produces missing-file errors (not silent corruption).

## 9. Retention

```bash
npm run retention
```

- Reads the per-organisation `retentionDays` setting (30–3650, default 365).
- Purges **only** soft-deleted documents older than the window, together with their unreferenced blobs.
- Deletes expired sessions, idempotency keys older than 7 days, metrics older than 180 days.
- Writes `document.purged` and `retention.purge_completed` audit events.
- Active documents are never deleted automatically.

Schedule daily via cron/Task Scheduler in production.

## 10. Storage growth

- Originals are deduplicated by SHA-256; page images are stored per page and version.
- Approximate footprint: an A4 digital invoice is 2–20 KB; a rendered page image is 100–250 KB; a scanned page adds the same again.
- `GET /settings` shows database size; `storageFootprint()` in `src/lib/maintenance/retention.ts` reports blob bytes and counts.

## 11. Logs and metrics

- Structured JSON lines with `ts`, `level`, `event`, `service`, plus IDs (`orgId`, `documentId`, `runId`, `jobId`).
- Document text, prompts and snippets are redacted from logs.
- `metric_events` stores stage durations, OCR page counts, extraction field counts, validation error counts, review actions. Query with SQL or extend `/api/health`.
- Correlate one document through `pipeline_runs` → `jobs` → `job_attempts` → `extraction_runs` → `fields` → `validation_results` → `review_decisions`.

## 12. Scaling

- Vertical first. OCR and PDF rendering dominate CPU; add worker processes (standalone) on the same shared storage.
- SQLite serialises writes; if sustained write concurrency is required, migrate to PostgreSQL and object storage. The queue claim uses `BEGIN IMMEDIATE`, which has a direct Postgres equivalent (`SELECT … FOR UPDATE SKIP LOCKED`).
- Rate limits are per process and in-memory.
- Do not place `data/` on a network share with unreliable locking.

## 13. Troubleshooting

| Error | Meaning | Fix |
|---|---|---|
| `PDF could not be parsed (corrupt, encrypted or unsupported)` | Validation parse failure | Re-export the PDF without encryption |
| `File content is not a recognised PDF, PNG or JPEG document` | Magic bytes do not match | Upload a real document; check the client's Content-Type |
| `Declared MIME type … does not match` | Spoofed/mismatched header | Send the correct type |
| `Live extraction provider is not configured` | `openai` selected without a key | Configure the key or switch to `heuristic` |
| `Document is not ready for approval` | Gate failed | Resolve listed blockers (fields, evidence, rules) |
| `A run is already active` | Reprocess while queued/running | Wait or cancel the run |
| `Cannot add a version … identical content` | Dedupe protection | Upload genuinely different content |
| `EADDRINUSE :3000` | Another process holds the port | Stop it or change the port |
| OCR returns nothing | Page image unreadable or language data missing | Check `/queue` error, inspect the page image, verify `data/tessdata` |

## 14. Exact verification commands

```bash
npm run typecheck
npm run test
npm run test:e2e
npm run bench:run
npm run smoke
npm run build
npm run release:check
```

Expected: TypeScript clean; 78 Vitest tests pass; 3 Playwright tests pass; benchmark reports 97.06% field accuracy (offline) or the live OpenCode Go range (90–94%); smoke prints all five stages `done`; production build succeeds; `npm run release:check` passes.
