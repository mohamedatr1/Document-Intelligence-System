import os from "node:os";
import { config } from "../config";
import { one, run } from "../db/client";
import { log } from "../observability/logging";
import { recordMetric } from "../observability/metrics";
import { nowIso } from "../util";
import {
  claimNextJob, completeJob, failJob, getRun, heartbeatJob, isRunCanceled, pendingJobsForRun, reclaimExpiredLeases, type JobRow, type Stage,
} from "./queue";
import { executeStage } from "./stages";

export type WorkerMode = "embedded" | "standalone";

const WORKER_HEARTBEAT_MS = config.worker.heartbeatMs;
const RECLAIM_INTERVAL_MS = 20_000;

declare global {
  // eslint-disable-next-line no-var
  var __docintelWorker: { stopped: boolean } | undefined;
  // eslint-disable-next-line no-var
  var __docintelReclaimTimer: ReturnType<typeof setInterval> | undefined;
}

function createWorkerId(mode: WorkerMode): string {
  return `${mode}-${os.hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;
}

function upsertWorker(id: string, mode: WorkerMode, status: string, currentJobId: string | null, deltas: { completed?: number; failed?: number } = {}): void {
  const existing = one<{ id: string }>("SELECT id FROM workers WHERE id = ?", id);
  const now = nowIso();
  if (!existing) {
    run(
      `INSERT INTO workers (id, hostname, pid, mode, status, current_job_id, started_at, last_heartbeat_at, jobs_completed, jobs_failed)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id, os.hostname(), process.pid, mode, status, currentJobId, now, now, deltas.completed ?? 0, deltas.failed ?? 0,
    );
    return;
  }
  run(
    `UPDATE workers SET status=?, current_job_id=?, last_heartbeat_at=?, jobs_completed = jobs_completed + ?, jobs_failed = jobs_failed + ? WHERE id=?`,
    status, currentJobId, now, deltas.completed ?? 0, deltas.failed ?? 0, id,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes at most one job. The job lease is extended by a heartbeat while the stage runs,
 * so a slow OCR/LLM call cannot be stolen by another worker. If this process dies the lease
 * expires and another worker reclaims the stage.
 */
export async function processOneJob(workerId: string, mode: WorkerMode): Promise<{ processed: boolean; jobId?: string; outcome?: "done" | "retry" | "dead" | "stale" }> {
  const job: JobRow | null = claimNextJob(workerId);
  if (!job) return { processed: false };

  upsertWorker(workerId, mode, "busy", job.id);
  const heartbeat = setInterval(() => {
    try { heartbeatJob(job.id, workerId); } catch (err) { log.warn("worker.heartbeat_failed", { jobId: job.id, error: (err as Error).message }); }
  }, WORKER_HEARTBEAT_MS);

  const started = Date.now();
  try {
    if (isRunCanceled(job.pipeline_run_id)) {
      run("UPDATE jobs SET status='canceled', finished_at=?, updated_at=? WHERE id=? AND status='leased' AND worker_id=?", nowIso(), nowIso(), job.id, workerId);
      upsertWorker(workerId, mode, "idle", null, { completed: 1 });
      return { processed: true, jobId: job.id, outcome: "done" };
    }
    const runRow = getRun(job.pipeline_run_id);
    if (!runRow) {
      run("UPDATE jobs SET status='dead', last_error='Pipeline run missing', updated_at=? WHERE id=? AND status='leased' AND worker_id=?", nowIso(), job.id, workerId);
      return { processed: true, jobId: job.id, outcome: "dead" };
    }

    const result = await executeStage(job.stage as Stage, runRow);
    const completed = completeJob(job, { nextStage: result.nextStage, note: result.note });
    if (!completed) {
      log.warn("job.stale_completion_ignored", { jobId: job.id, stage: job.stage, runId: job.pipeline_run_id });
      upsertWorker(workerId, mode, "idle", null);
      return { processed: true, jobId: job.id, outcome: "stale" };
    }
    recordMetric(job.org_id, "job.duration_ms", Date.now() - started, "ms", { stage: job.stage });
    upsertWorker(workerId, mode, "idle", null, { completed: 1 });
    log.info("job.done", { jobId: job.id, stage: job.stage, runId: job.pipeline_run_id, ms: Date.now() - started });
    return { processed: true, jobId: job.id, outcome: "done" };
  } catch (err) {
    const message = (err as Error).message || "Unknown stage error";
    const permanent = (err as { retryable?: unknown })?.retryable === false;
    const outcome = failJob(job, message, { forceDead: permanent });
    if (outcome === "stale") {
      upsertWorker(workerId, mode, "idle", null);
      return { processed: true, jobId: job.id, outcome };
    }
    recordMetric(job.org_id, "job.failure", 1, "job", { stage: job.stage, outcome });
    upsertWorker(workerId, mode, "idle", null, { failed: 1 });
    log.error("job.failed", { jobId: job.id, stage: job.stage, runId: job.pipeline_run_id, outcome, error: message });
    return { processed: true, jobId: job.id, outcome };
  } finally {
    clearInterval(heartbeat);
  }
}

export async function drainUntil(workerId: string, mode: WorkerMode, shouldStop: () => boolean, timeoutMs = 300_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shouldStop()) return;
    const result = await processOneJob(workerId, mode);
    if (!result.processed) {
      if (shouldStop()) return;
      await sleep(200);
      continue;
    }
  }
  throw new Error(`Worker drain timed out after ${timeoutMs}ms`);
}

export async function drainRun(runId: string, timeoutMs = 300_000): Promise<void> {
  const workerId = createWorkerId("standalone");
  await drainUntil(
    workerId,
    "standalone",
    () => {
      const runRow = getRun(runId);
      const pending = pendingJobsForRun(runId);
      return Boolean(runRow && pending === 0 && !["queued", "running"].includes(runRow.status));
    },
    timeoutMs,
  );
  const runRow = getRun(runId);
  if (runRow && runRow.status === "failed") {
    throw new Error(`Pipeline run failed: ${runRow.error ?? "unknown error"}`);
  }
}

export function startEmbeddedWorker(): { stop: () => void } {
  if (globalThis.__docintelWorker) return { stop: () => { if (globalThis.__docintelWorker) globalThis.__docintelWorker.stopped = true; } };
  const state = { stopped: false };
  globalThis.__docintelWorker = state;
  const workerId = createWorkerId("embedded");
  upsertWorker(workerId, "embedded", "starting", null);

  if (!globalThis.__docintelReclaimTimer) {
    globalThis.__docintelReclaimTimer = setInterval(() => {
      try { reclaimExpiredLeases(workerId); } catch (err) { log.warn("worker.reclaim_failed", { error: (err as Error).message }); }
    }, RECLAIM_INTERVAL_MS);
    globalThis.__docintelReclaimTimer.unref?.();
  }

  const heartbeatTimer = setInterval(() => {
    try { run("UPDATE workers SET last_heartbeat_at=? WHERE id=?", nowIso(), workerId); } catch { /* ignore */ }
  }, WORKER_HEARTBEAT_MS);
  heartbeatTimer.unref?.();

  void (async () => {
    upsertWorker(workerId, "embedded", "idle", null);
    log.info("worker.started", { workerId, mode: "embedded", pid: process.pid });
    while (!state.stopped) {
      try {
        const result = await processOneJob(workerId, "embedded");
        if (!result.processed) await sleep(config.worker.pollMs);
      } catch (err) {
        log.error("worker.loop_error", { error: (err as Error).message });
        await sleep(config.worker.pollMs);
      }
    }
    upsertWorker(workerId, "embedded", "stopped", null);
    clearInterval(heartbeatTimer);
    log.info("worker.stopped", { workerId });
  })();

  return { stop: () => { state.stopped = true; } };
}

export async function runStandaloneWorker(): Promise<void> {
  const state = { stopped: false };
  const workerId = createWorkerId("standalone");
  upsertWorker(workerId, "standalone", "starting", null);

  const shutdown = (signal: string) => {
    log.info("worker.shutdown_requested", { workerId, signal });
    state.stopped = true;
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  reclaimExpiredLeases(workerId);
  upsertWorker(workerId, "standalone", "idle", null);
  const heartbeatTimer = setInterval(() => {
    try { run("UPDATE workers SET last_heartbeat_at=? WHERE id=?", nowIso(), workerId); } catch { /* ignore */ }
  }, WORKER_HEARTBEAT_MS);
  heartbeatTimer.unref?.();
  log.info("worker.started", { workerId, mode: "standalone", pid: process.pid, leaseMs: config.worker.leaseMs });

  let lastReclaim = Date.now();
  while (!state.stopped) {
    if (Date.now() - lastReclaim > RECLAIM_INTERVAL_MS) {
      reclaimExpiredLeases(workerId);
      lastReclaim = Date.now();
    }
    const result = await processOneJob(workerId, "standalone").catch((err) => {
      log.error("worker.loop_error", { error: (err as Error).message });
      return { processed: false };
    });
    if (!result.processed) await sleep(config.worker.pollMs);
  }
  upsertWorker(workerId, "standalone", "stopped", null);
  clearInterval(heartbeatTimer);
  log.info("worker.stopped", { workerId, pid: process.pid });
  await sleep(50);
}

export function workerHealth() {
  return {
    workers: (globalThis as unknown as { __docintelWorker?: unknown }).__docintelWorker ? "embedded-active" : "embedded-inactive",
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
  };
}
