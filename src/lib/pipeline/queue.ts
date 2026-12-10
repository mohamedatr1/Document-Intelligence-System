import { config } from "../config";
import { all, db, one, run, withTransaction } from "../db/client";
import { errors } from "../errors";
import { recordAudit } from "../observability/audit";
import { log } from "../observability/logging";
import { recordMetric } from "../observability/metrics";
import { isoPlusMs, newId, nowIso, safeJsonParse } from "../util";
import type { ClassificationResult } from "../classification/classifier";

export const STAGE_ORDER = ["inspect", "classify", "extract", "validate", "finalize"] as const;
export type Stage = (typeof STAGE_ORDER)[number];

export type RunRow = {
  id: string;
  org_id: string;
  document_id: string;
  document_version_id: string;
  status: "queued" | "running" | "needs_review" | "completed" | "failed" | "canceled";
  stage: string | null;
  provider: string;
  extractor_version: string;
  schema_key: string | null;
  classification_json: string | null;
  requested_category: string | null;
  attempt_of_run_id: string | null;
  triggered_by: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type JobRow = {
  id: string;
  org_id: string;
  pipeline_run_id: string;
  document_version_id: string;
  stage: string;
  status: "pending" | "leased" | "done" | "failed" | "dead" | "canceled" | "skipped";
  attempts: number;
  max_attempts: number;
  run_after: string;
  lease_until: string | null;
  worker_id: string | null;
  idempotency_key: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  cancel_requested: number;
};

export function enqueuePipelineRun(params: {
  orgId: string;
  documentId: string;
  documentVersionId: string;
  triggeredBy: string;
  providerKey: string;
  extractorVersion?: string;
  requestedCategory?: string | null;
  attemptOfRunId?: string | null;
}): { runId: string; jobId: string } {
  const runId = newId("run");
  const jobId = newId("job");
  const now = nowIso();
  const version = one<{ org_id: string; document_id: string }>(
    "SELECT org_id, document_id FROM document_versions WHERE id = ?",
    params.documentVersionId,
  );
  if (!version || version.org_id !== params.orgId) throw errors.notFound("Document version not found in this organisation");

  run(
    `INSERT INTO pipeline_runs (id, org_id, document_id, document_version_id, status, stage, provider, extractor_version, requested_category,
      attempt_of_run_id, triggered_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    runId, params.orgId, params.documentId, params.documentVersionId, "queued", null,
    params.providerKey, params.extractorVersion ?? "1.0.0", params.requestedCategory ?? null,
    params.attemptOfRunId ?? null, params.triggeredBy, now, now,
  );
  run(
    `INSERT INTO jobs (id, org_id, pipeline_run_id, document_version_id, stage, status, attempts, max_attempts, run_after, idempotency_key, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    jobId, params.orgId, runId, params.documentVersionId, "inspect", "pending", 0,
    config.worker.maxAttempts, now, `${runId}:inspect`, now, now,
  );
  return { runId, jobId };
}

export function getRun(runId: string): RunRow | undefined {
  return one<RunRow>("SELECT * FROM pipeline_runs WHERE id = ?", runId);
}

export function getRunForOrg(orgId: string, runId: string): RunRow {
  const row = one<RunRow>("SELECT * FROM pipeline_runs WHERE id = ? AND org_id = ?", runId, orgId);
  if (!row) throw errors.notFound("Pipeline run not found");
  return row;
}

export function classificationOf(run: RunRow): ClassificationResult | null {
  return safeJsonParse<ClassificationResult | null>(run.classification_json, null);
}

function insertNextJob(runRow: RunRow, stage: Stage, delayMs = 0): string | null {
  const id = newId("job");
  const now = nowIso();
  const res = run(
    `INSERT OR IGNORE INTO jobs (id, org_id, pipeline_run_id, document_version_id, stage, status, attempts, max_attempts, run_after, idempotency_key, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, runRow.org_id, runRow.id, runRow.document_version_id, stage, "pending", 0,
    config.worker.maxAttempts, delayMs ? isoPlusMs(delayMs) : now, `${runRow.id}:${stage}`, now, now,
  );
  return res.changes ? id : null;
}

export function nextStageAfter(stage: Stage, opts: { skipExtract?: boolean } = {}): Stage | null {
  if (stage === "inspect") return "classify";
  if (stage === "classify") return opts.skipExtract ? "validate" : "extract";
  if (stage === "extract") return "validate";
  if (stage === "validate") return "finalize";
  return null;
}

export function claimNextJob(workerId: string): JobRow | null {
  return withTransaction(() => {
    const now = nowIso();
    const candidate = one<JobRow>(
      `SELECT j.* FROM jobs j
       JOIN pipeline_runs r ON r.id = j.pipeline_run_id
       WHERE j.status = 'pending' AND j.run_after <= ? AND j.cancel_requested = 0
         AND r.status IN ('queued','running')
       ORDER BY j.created_at ASC, CASE j.stage WHEN 'inspect' THEN 0 WHEN 'classify' THEN 1 WHEN 'extract' THEN 2 WHEN 'validate' THEN 3 ELSE 4 END ASC
       LIMIT 1`,
      now,
    );
    if (!candidate) return null;
    const updated = run(
      `UPDATE jobs SET status='leased', worker_id=?, lease_until=?, attempts=attempts+1, started_at=?,
         updated_at=?, last_error=NULL
       WHERE id = ? AND status = 'pending'`,
      workerId, isoPlusMs(config.worker.leaseMs), now, now, candidate.id,
    );
    if (!updated.changes) return null;
    run(
      `INSERT INTO job_attempts (id, org_id, job_id, attempt_no, worker_id, status, started_at)
       VALUES (?,?,?,?,?,?,?)`,
      newId("att"), candidate.org_id, candidate.id, candidate.attempts + 1, workerId, "running", now,
    );
    run("UPDATE pipeline_runs SET status='running', started_at=COALESCE(started_at, ?), updated_at=? WHERE id = ? AND status='queued'", now, now, candidate.pipeline_run_id);
    return one<JobRow>("SELECT * FROM jobs WHERE id = ?", candidate.id) ?? null;
  });
}

export function heartbeatJob(jobId: string, workerId: string): void {
  run("UPDATE jobs SET lease_until=? WHERE id=? AND status='leased' AND worker_id=?", isoPlusMs(config.worker.leaseMs), jobId, workerId);
}

export function completeJob(job: JobRow, opts: { nextStage: Stage | null; note?: string }): boolean {
  const now = nowIso();
  const workerId = job.worker_id;
  if (!workerId) return false;

  return withTransaction(() => {
    const current = one<JobRow>("SELECT * FROM jobs WHERE id = ?", job.id);
    const runRow = getRun(job.pipeline_run_id);
    if (!current || !runRow || current.status !== "leased" || current.worker_id !== workerId) return false;

    const duration = Math.max(0, Date.now() - new Date(current.started_at ?? now).getTime());
    if (runRow.status === "canceled") {
      run("UPDATE jobs SET status='canceled', finished_at=?, duration_ms=?, lease_until=NULL, updated_at=? WHERE id=? AND status='leased' AND worker_id=?", now, duration, now, job.id, workerId);
      return false;
    }

    const updated = run(
      `UPDATE jobs SET status='done', finished_at=?, duration_ms=?, lease_until=NULL, updated_at=? WHERE id=? AND status='leased' AND worker_id=?`,
      now, duration, now, job.id, workerId,
    );
    if (!updated.changes) return false;
    run(
      `UPDATE job_attempts SET status='done', finished_at=?, duration_ms=? WHERE id = (
         SELECT id FROM job_attempts WHERE job_id = ? AND status='running' AND worker_id=? ORDER BY started_at DESC LIMIT 1)`,
      now, duration, job.id, workerId,
    );
    if (!opts.nextStage) {
      run("UPDATE pipeline_runs SET status='completed', stage=?, finished_at=?, updated_at=?, error=NULL WHERE id=? AND status IN ('queued','running')", job.stage, now, now, runRow.id);
      return true;
    }
    insertNextJob(runRow, opts.nextStage);
    run("UPDATE pipeline_runs SET stage=?, updated_at=? WHERE id=? AND status IN ('queued','running')", job.stage, now, runRow.id);
    return true;
  });
}

export function failJob(job: JobRow, error: string, opts: { forceDead?: boolean } = {}): "retry" | "dead" | "stale" {
  const now = nowIso();
  const truncated = error.slice(0, 2000);
  const workerId = job.worker_id;
  if (!workerId) return "stale";

  const result = withTransaction((): { outcome: "retry" | "dead" | "stale"; attempts: number; exhausted: boolean } => {
    const current = one<JobRow>("SELECT * FROM jobs WHERE id = ?", job.id);
    const runRow = getRun(job.pipeline_run_id);
    if (!current || current.status !== "leased" || current.worker_id !== workerId) {
      return { outcome: "stale", attempts: job.attempts, exhausted: false };
    }
    const attempts = current.attempts;
    const exhausted = Boolean(opts.forceDead) || attempts >= current.max_attempts;
    const duration = Math.max(0, Date.now() - new Date(current.started_at ?? now).getTime());

    run(
      "UPDATE job_attempts SET status=?, finished_at=?, duration_ms=?, error=? WHERE id = (SELECT id FROM job_attempts WHERE job_id=? AND status='running' AND worker_id=? ORDER BY started_at DESC LIMIT 1)",
      exhausted ? "failed" : "retry", now, duration, truncated, job.id, workerId,
    );
    if (exhausted) {
      const updated = run("UPDATE jobs SET status='dead', finished_at=?, duration_ms=?, last_error=?, lease_until=NULL, updated_at=? WHERE id=? AND status='leased' AND worker_id=?", now, duration, truncated, now, job.id, workerId);
      if (!updated.changes) return { outcome: "stale", attempts, exhausted };
      if (runRow) {
        run("UPDATE pipeline_runs SET status='failed', error=?, finished_at=?, updated_at=? WHERE id=? AND status IN ('queued','running')", truncated, now, now, runRow.id);
        run("UPDATE documents SET status='failed', updated_at=? WHERE id=? AND status NOT IN ('approved','deleted')", now, runRow.document_id);
      }
    } else {
      const backoff = Math.min(60_000, 1000 * Math.pow(3, attempts));
      const updated = run(
        "UPDATE jobs SET status='pending', run_after=?, last_error=?, lease_until=NULL, updated_at=? WHERE id=? AND status='leased' AND worker_id=?",
        isoPlusMs(backoff), truncated, now, job.id, workerId,
      );
      if (!updated.changes) return { outcome: "stale", attempts, exhausted };
    }
    return { outcome: exhausted ? "dead" : "retry", attempts, exhausted };
  });

  if (result.outcome === "stale") {
    log.warn("job.stale_failure_ignored", { jobId: job.id, stage: job.stage, runId: job.pipeline_run_id });
    return "stale";
  }
  recordMetric(job.org_id, result.exhausted ? "job.dead" : "job.retry", 1, "job", { stage: job.stage, attempts: result.attempts });
  if (result.exhausted) log.error("job.dead", { jobId: job.id, stage: job.stage, runId: job.pipeline_run_id, attempts: result.attempts });
  else log.warn("job.retry", { jobId: job.id, stage: job.stage, attempts: result.attempts });
  return result.outcome;
}

export function reclaimExpiredLeases(workerId: string, orgId?: string): number {
  const now = nowIso();
  const expired = orgId
    ? all<JobRow>("SELECT * FROM jobs WHERE status='leased' AND org_id=? AND lease_until IS NOT NULL AND lease_until < ?", orgId, now)
    : all<JobRow>("SELECT * FROM jobs WHERE status='leased' AND lease_until IS NOT NULL AND lease_until < ?", now);
  for (const job of expired) {
    withTransaction(() => {
      const current = one<JobRow>("SELECT * FROM jobs WHERE id=?", job.id);
      if (!current || current.status !== "leased") return;
      const runRow = getRun(current.pipeline_run_id);
      run(
        "UPDATE job_attempts SET status='failed', finished_at=?, error=? WHERE job_id=? AND status='running'",
        now, "Worker lease expired; the worker is presumed crashed and the stage will be retried", current.id,
      );
      if (current.cancel_requested === 1 || runRow?.status === "canceled") {
        run("UPDATE jobs SET status='canceled', cancel_requested=1, finished_at=?, last_error=?, lease_until=NULL, worker_id=NULL, updated_at=? WHERE id=? AND status='leased'", now, "Run canceled while the worker lease expired", now, current.id);
        return;
      }
      if (current.attempts >= current.max_attempts) {
        run("UPDATE jobs SET status='dead', finished_at=?, last_error=?, lease_until=NULL, worker_id=NULL, updated_at=? WHERE id=? AND status='leased'", now, "Worker lease expired and retry budget is exhausted", now, current.id);
        run("UPDATE pipeline_runs SET status='failed', error=?, finished_at=?, updated_at=? WHERE id=? AND status IN ('queued','running')", "Worker crash: lease expired", now, now, current.pipeline_run_id);
        run("UPDATE documents SET status='failed', updated_at=? WHERE id=(SELECT document_id FROM pipeline_runs WHERE id=?) AND status NOT IN ('approved','deleted')", now, current.pipeline_run_id);
      } else {
        run("UPDATE jobs SET status='pending', run_after=?, last_error=?, lease_until=NULL, worker_id=NULL, updated_at=? WHERE id=? AND status='leased'", now, "Lease expired; reclaimed for retry", now, current.id);
        run("UPDATE pipeline_runs SET updated_at=?, error=? WHERE id=? AND status IN ('queued','running')", now, "Recovered from worker crash", current.pipeline_run_id);
      }
    });
  }
  if (expired.length) log.warn("queue.leases_reclaimed", { workerId, count: expired.length, orgId: orgId ?? "all" });
  return expired.length;
}

export function cancelPipelineRun(orgId: string, runId: string, actorId: string): { canceledJobs: number } {
  const runRow = one<RunRow>("SELECT * FROM pipeline_runs WHERE id = ? AND org_id = ?", runId, orgId);
  if (!runRow) throw errors.notFound("Pipeline run not found");
  if (runRow.status === "completed" || runRow.status === "failed") {
    throw errors.conflict(`Run is already ${runRow.status}`);
  }
  const now = nowIso();
  const res = run(
    "UPDATE jobs SET status='canceled', cancel_requested=1, updated_at=?, finished_at=? WHERE pipeline_run_id=? AND status IN ('pending')",
    now, now, runId,
  );
  run("UPDATE jobs SET cancel_requested=1, updated_at=? WHERE pipeline_run_id=? AND status='leased'", now, runId);
  run("UPDATE pipeline_runs SET status='canceled', finished_at=?, updated_at=? WHERE id=?", now, now, runId);
  run("UPDATE documents SET status='uploaded', updated_at=? WHERE id=? AND status='processing'", now, runRow.document_id);
  recordAudit({ orgId, actor: { type: "user", id: actorId }, action: "run.canceled", entityType: "pipeline_run", entityId: runId, metadata: { canceledJobs: res.changes } });
  return { canceledJobs: res.changes };
}

export function isRunCanceled(runId: string): boolean {
  const row = one<{ status: string }>("SELECT status FROM pipeline_runs WHERE id = ?", runId);
  return row?.status === "canceled";
}

export function runHistoryForVersion(orgId: string, versionId: string) {
  return all<RunRow & { job_count: number }>(
    `SELECT r.*, (SELECT COUNT(*) FROM jobs j WHERE j.pipeline_run_id = r.id) job_count
     FROM pipeline_runs r WHERE r.org_id = ? AND r.document_version_id = ? ORDER BY r.created_at DESC`,
    orgId, versionId,
  );
}

export function dbQueueSnapshot() {
  const rows = all<{ status: string; stage: string; c: number }>("SELECT status, stage, COUNT(*) c FROM jobs GROUP BY status, stage");
  return rows;
}

export function jobDiagnostics(jobId: string) {
  return {
    job: one<JobRow>("SELECT * FROM jobs WHERE id = ?", jobId),
    attempts: all<{ attempt_no: number; status: string; error: string | null; started_at: string; finished_at: string | null; duration_ms: number | null; worker_id: string }>(
      "SELECT attempt_no, status, error, started_at, finished_at, duration_ms, worker_id FROM job_attempts WHERE job_id = ? ORDER BY attempt_no",
      jobId,
    ),
  };
}

export function pendingJobsForRun(runId: string): number {
  return one<{ c: number }>("SELECT COUNT(*) c FROM jobs WHERE pipeline_run_id = ? AND status IN ('pending','leased')", runId)?.c ?? 0;
}

export function ensureDatabaseReady(): void {
  db.prepare("SELECT 1").get();
}
