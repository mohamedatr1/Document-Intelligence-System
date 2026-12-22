# Security & Privacy

## 1. Scope and assumptions

This document covers the application as implemented: one Node.js process (Next.js) plus workers, SQLite, and local filesystem storage. It assumes the host is operated by the deploying organisation. It does **not** claim a hardened multi-tenant SaaS posture, external penetration testing, or compliance certification. Where a control depends on infrastructure (disk encryption, backups, network access), that is stated.

## 2. Assets

- Original documents and rendered page images (potentially confidential).
- Extracted values and evidence, including review decisions and approvals.
- Identities, sessions, API keys, password hashes.
- Processing integrity (which version was processed, with which provider/schema, and what a human approved).

## 3. Actors and trust boundaries

| Actor | Trust |
|---|---|
| Anonymous internet user | Untrusted; sees login only |
| Authenticated viewer/reviewer/admin | Authenticated, role-scoped, inside one organisation |
| API-key integration | Authenticated machine principal, reviewer-level ingestion, one organisation |
| Uploaded document content | **Untrusted data**, never instructions |
| External model provider | Untrusted output; optional and disabled by default |

Boundaries: browser ↔ Next.js; Next.js ↔ SQLite/filesystem; worker ↔ providers; organisation ↔ organisation.

## 4. Threat model and controls

| # | Threat | Vector | Controls | Evidence |
|---|---|---|---|---|
| 1 | Malicious file upload | Polyglot, spoofed MIME, corrupt PDF, zip bomb | Magic-byte sniffing; declared MIME must match bytes; full PDF parse; encrypted/corrupt rejected; page limit (60); 25 MB limit; image decode + 40 MP pixel budget; no archive handling; files stored outside the web root | `tests/upload-security.test.ts` (9 tests), E2E "rejects a non-document upload safely" |
| 2 | Parser exploit / code execution | Embedded PDF JavaScript, launch actions | PDF.js `isEvalSupported:false`; documents never opened in a browser viewer; bytes never executed; `/JavaScript`, `/Launch`, `/EmbeddedFile` flagged and audited; page images are the only rendered output | `src/lib/documents/pdf-text.ts`, `file-validation.ts` |
| 3 | Resource exhaustion | Huge pages, many pages, OCR bombs, upload floods | 25 MB / 60 pages / 40 MP caps; OCR serialised per worker with a 120 s timeout; per-org pending-document cap (500); upload rate limit (60/min/org); login rate limit (20/15 min per IP+email); worker lease bounds stuck stages | `src/lib/ingest/*`, `src/lib/documents/ocr.ts`, `src/lib/http.ts` |
| 4 | Cross-tenant access | Guessing IDs/URLs, API calls | Every query includes `org_id`; file and page routes re-resolve document → version → blob with the session org; API keys are bound to one org; role checks on mutations | Integration test "tenant isolation"; E2E logs in as Contoso and receives 404 for a Northwind document |
| 5 | Unauthorised download | Direct storage URL | Blobs are not served statically; no public URLs; content is read only through `/api/documents/:id/file` and page routes after auth; `Cache-Control: private, no-store` | Route implementations |
| 6 | Prompt injection in documents | Instructions targeting the extractor | Document text delimited as untrusted; system prompt forbids following content instructions; model has no tools; strict JSON schema; unknown paths dropped; every quote verified against our text layer; injection indicators raise warnings/audit; human approval remains mandatory | `tests/validation.test.ts`, `tests/pipeline.integration.test.ts` (injected total remains 1785, not 1.00), benchmark case `inv_prompt_injection` |
| 7 | Fabricated evidence | Model invents pages/quotes | Page numbers are derived from our text layer, never accepted from the provider; quotes not found are `unsupported`, with no bbox and a blocking validation error; numbers must match as a complete token (sign, decimal scale and grouping), so prefixes or sign flips are `weak`, not `supported`; approval is refused for unsupported evidence | `tests/validation.test.ts` "invented quote", "numeric token", "sign-flipped", `associateEvidence` |
| 8 | Unsafe output interpretation | Treating JSON as trusted | Zod strict validation; raw vs normalised values separated; no silent coercion; schema failures recorded; no arbitrary actions from output | `tests/schemas.test.ts` |
| 9 | Credential attacks | Password brute force, session theft, MFA bypass/replay | scrypt with per-user salts; generic login error; rate limiting; opaque 32-byte session tokens stored as SHA-256; HttpOnly, SameSite=Lax cookies; server-side expiry; cookie `Secure` when configured; TOTP MFA with individually salted, single-use recovery codes; admin/owner MFA enrollment can be enforced | `src/lib/auth/*`, `tests/identity.test.ts` |
| 10 | API key leakage/abuse | Stolen bearer token | Keys shown once, stored as SHA-256, prefixed for identification, revocable, last-used timestamp; per-key rate limit; org-scoped | Settings UI, `api_keys` table |
| 11 | Authorization bypass through UI | Hidden buttons | Every mutation re-checks role server-side (`requireReviewer`/admin), including bulk actions, approval, reprocess, delete and API keys | `review-service.ts`, route handlers |
| 12 | Sensitive data in logs | Debugging/log aggregation | Structured logs redact keys matching password/token/secret/cookie/snippet/content/text/prompt; document text is never logged; audit metadata excludes content | `src/lib/observability/logging.ts` |
| 13 | Temporary file leakage | Extraction temp dirs | No extraction temp files; blobs written with `wx` to a unique temp name then renamed; quarantine directory for rejected bytes (policy-controlled) | `blob-store.ts` |
| 14 | Retention / deletion failures | Data kept forever | Soft delete stops processing; purge job removes soft-deleted documents past policy, releases blobs, expires sessions/keys/metrics; every purge audited | `src/lib/maintenance/retention.ts`, `npm run retention` |
| 15 | Data leakage to a model provider | Sending documents externally | Default provider is fully offline; live provider requires explicit env + key; only extracted text is sent (not files); provider status is displayed to users; decision documented | `README.md`, `docs/EVALUATION.md` |
| 16 | Approval of unverified data | Workflow shortcuts | Server-enforced gate: required approvals, evidence, zero error rules; snapshot hash; reopening revokes; approved documents reject field and request-changes/reject mutations until reopened; soft-deleted documents reject review and reprocess mutations | Integration tests, `approvalReadiness`, `review.integration.test.ts` reopen/guard tests |

## 5. Adversarial test coverage

- Prompt-injection PDF: injection lines present, real total preserved, `SEC-INJECT-001` raised.
- Fake PDF with script content: rejected before parsing.
- MIME mismatch: rejected.
- Oversized and corrupt PDFs: rejected.
- Invented evidence quote: marked unsupported with no coordinates.
- Numeric evidence prefix/sign mismatch (for example `100` quoted from `100.50` or `-100.00`): marked weak, not supported.
- Unsupported-evidence field: approval API refuses.
- Cross-organisation document access: 404 at page, file and image routes.
- Worker crash during a stage: lease reclaimed and job retried.
- Permanent extraction failure: run failed, OCR preserved, error recorded.
- Duplicate invoice: business rule blocks approval.
- Ambiguous date: no guessed value; structural error raised.
- Approved-document mutation without reopen: rejected; reopen revokes the snapshot, permits edits and a new approval snapshot.
- Review or reprocess mutation on a soft-deleted document: rejected.
- MFA recovery code verified once and consumed; legacy full-set hashes fail closed; admin MFA enforcement blocks unenrolled owner/admin sessions.

## 6. Data handling and provider limitations

- OCR (Tesseract WASM), PDF parsing and extraction run on the host. The default configuration makes **no external network calls** during processing.
- If `DOC_INTEL_EXTRACTION_PROVIDER=openai` with a key, the extractor sends **page text only** to the configured endpoint. Document bytes and page images are not sent. The provider's retention, residency and training policies are outside this application's control and must be assessed by the deploying organisation.
- A dedicated OpenCode Go key (`OPENCODE_GO_API_KEY`, not OpenAI) is configured for `https://opencode.ai/inference/go/v1` with model `deepseek-v4.1-flash`, `x-opencode-session` and a custom user agent. The endpoint and structured extraction were verified, and two live benchmark runs measured 93.79% and 90.08% field accuracy with 96–97% evidence support. Live output is slower (p95 30.5–106.7 s) and line-item recall varies; every value still requires evidence verification and human approval. `npm run provider:check` reproduces the connectivity check.
- The adapter falls back once to prompt-only JSON if a provider rejects JSON-schema `response_format`; the output is still schema-validated and evidence-verified.
- Evaluation uses synthetic documents only.

## 7. Encryption, secrets, retention

- **In transit:** TLS is expected at the reverse proxy; the app sets security headers including nonce-based CSP, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` and HSTS (production). Set `DOC_INTEL_COOKIE_SECURE=true` behind HTTPS; the `__Host-` cookie prefix is used over HTTPS.
- **At rest:** documents and page images are AES-256-GCM encrypted at rest when `DOC_INTEL_ENCRYPTION_KEY` is set (`npm run encrypt:blobs` migrates legacy blobs; plaintext remains readable until the key is configured). The SQLite database itself is not encrypted by the app — rely on volume encryption and filesystem permissions, and protect the encryption/signing keys (losing the encryption key makes blobs unrecoverable).
- **Secrets:** environment variables only; never exposed to the browser. Provider status exposes only booleans and the model name.
- **Retention:** configurable per organisation (30–3650 days). Only soft-deleted documents are purged automatically; active documents require an explicit admin delete first.
- **Backups:** `npm run backup` writes a consistent SQLite backup (VACUUM INTO fallback) plus a blob copy and manifest; `npm run backup:verify -- backups/<timestamp>` checks integrity, schema version and blob counts. Verified on this workspace (integrity `ok`, 30 tables, 215 blobs).

## 8. Residual risks

1. SQLite and blob storage are single-node; a compromised host exposes all tenant data on it.
2. Prompt-injection detection is heuristic; the real boundary is data-only model output plus human approval.
3. The deterministic extractor can misread unusual layouts; evidence + review mitigates but does not eliminate this.
4. OCR on degraded scans can produce plausible but wrong text; it is flagged as weak only below 60% confidence or on non-text-heavy values. Reviewers must compare with the page.
5. Rate limits are durable in SQLite (single-host contract); scale-out requires a shared store.
6. MFA is TOTP-based (authenticator app + recovery codes); there is no SSO/SCIM or field-level permissions.
7. Approval snapshots are HMAC-signed when `DOC_INTEL_APPROVAL_SIGNING_KEY` is set; an external trust anchor / PKI is still out of scope.
8. Denial of service at the network layer is delegated to the hosting environment.
9. PDFium/Tesseract are third-party parsers; keep dependencies patched.

## 9. Deployment hardening checklist

- [ ] Set `DOC_INTEL_COOKIE_SECURE=true` and terminate TLS.
- [ ] Set `DOC_INTEL_ENCRYPTION_KEY` and `DOC_INTEL_APPROVAL_SIGNING_KEY` (store them separately from backups); run `npm run encrypt:blobs`.
- [ ] Replace all seeded users and passwords; remove demo accounts; bootstrap the first owner with `npm run bootstrap:admin`.
- [ ] Restrict filesystem permissions on `data/` to the service account.
- [ ] Enable disk encryption and tested backups (DB + blobs) on a schedule.
- [ ] Run behind a reverse proxy with request-size and rate limits; serve HTTPS.
- [ ] Keep `DOC_INTEL_EMBEDDED_WORKER=false` and supervise `npm run worker`.
- [ ] Decide and document whether a live model provider is permitted; if not, keep the offline provider.
- [ ] Schedule `npm run retention` and monitor dead-letter jobs and provider failures.
- [ ] Review CSP for your asset/CDN needs; the default is self-only with per-request nonces.
