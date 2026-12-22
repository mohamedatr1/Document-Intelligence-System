# Monitoring, Alerting & Load Testing

## Health endpoints

- `GET /api/health/live` — liveness probe; no database dependency; returns `200 {"ok":true}`.
- `GET /api/health/ready` — readiness probe; checks PostgreSQL connectivity and storage
  configuration; returns `200` when ready or `503` with sanitized checks when not.
- `GET /api/health` — authenticated workspace health: queue counts, providers, failures, uptime.

Configure an external uptime monitor (for example Better Stack, UptimeRobot or Vercel Checks) to
probe `https://documents.mbattari.com/api/health/ready` every 60 seconds from at least two
regions, alerting the operator on two consecutive failures. Also probe `/api/health/live` to
distinguish edge/platform outages from database/storage outages.

> The external monitor account and alert destination (email/Slack/SMS) must be created by the
> operator; no monitoring vendor credentials are provisioned by this repository.

## Logs and error signals

Application logs are structured JSON to stdout/stderr and are visible in Vercel Runtime Logs.
Useful events to alert on:

- `http.internal_error` (server errors)
- `job.failed` / `email.password_reset_failed` / `email.verification_failed`
- `worker.disabled` is informational only; `worker.start_failed` indicates a local worker issue
- `quota_exceeded` responses (HTTP 403) and `rateLimited` (HTTP 429) trends
- `workspace.deleted` (self-service deletion audit in logs)

Recommended: connect a Vercel Log Drain or an error-tracking integration (Sentry, etc.) to the
production project and create alerts for error-rate spikes, function duration > 250 seconds,
queue dead-letter growth and email delivery failures. These integrations require an operator
account; configure them in Vercel → Project → Integrations/Log Drains.

## Cost and usage monitoring

- Settings → Usage & quotas shows per-workspace documents this month, storage used and active
  members against enforced quotas (`DOC_INTEL_QUOTA_*` defaults; per-org override in
  `org_settings.quota`).
- Vercel dashboard → Usage: monitor function invocations/duration, data transfer, Blob
  operations/storage and queue usage. Set spend/usage alerts if available on your plan.
- Neon dashboard: monitor database storage, compute hours and connection counts.
- Resend dashboard: monitor sent emails, bounces and domain verification status; keep the root
  Zoho MX records and disable Resend receiving on the root domain if only sending is required.

## Function duration and OCR guardrails

Production functions are capped at 300 seconds. Image-only pages require OCR and are capped by
`DOC_INTEL_MAX_OCR_PAGES` (default 10 on Vercel, 60 locally); documents exceeding the OCR page
limit are rejected early with a clear inspection error rather than timing out mid-job. Very large
PDFs near 25 MB / 60 pages should be split by the client or the deployment moved to a plan with
higher function duration.

## Load test

Run a non-destructive HTTP smoke load test (health, readiness, login/register/forgot pages):

```bash
npm run load:test -- --url https://documents.mbattari.com --requests 50 --concurrency 10
```

This verifies latency and error rate on public pages and health checks. It is a smoke baseline,
not a full capacity/cost test; for true scale testing, use a test workspace and benchmark document
uploads in an isolated environment, watching queue depth, function duration and database
connections.

**Baseline measured on 22 December 2026** against `https://documents.mbattari.com`
(50 requests, concurrency 10, 5 public paths, two runs): 50/50 HTTP 200 both times; run 1 p50
200 ms / p95 527 ms / max 730 ms (33.89 req/s); run 2 p50 213 ms / p95 1315 ms / max 1359 ms
(25.24 req/s) on a Vercel Hobby deployment.
