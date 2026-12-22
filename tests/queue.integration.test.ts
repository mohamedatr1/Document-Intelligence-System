import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { all, one, run } from "@/lib/db/client";
import { setup, clearOrgDocuments, caseByKey, ingest, userFor, type TestOrg } from "./helpers";
import { pdfFromPages } from "@/lib/benchmark/generator";
import { ingestDocument } from "@/lib/ingest/ingest-service";
import {
  cancelPipelineRun, claimNextJob, completeJob, failJob, getRun, reclaimExpiredLeases,
} from "@/lib/pipeline/queue";
import { processOneJob, drainRun } from "@/lib/pipeline/worker";
import { reprocessDocument } from "@/lib/documents/review-service";

let org: TestOrg;
let reviewer: Awaited<ReturnType<typeof userFor>>;

beforeAll(async () => {
  const seeded = await setup();
  org = seeded.northwind;
  reviewer = await userFor("reviewer@northwind.test");
});

beforeEach(async () => {
  await clearOrgDocuments(org.orgId);
});

async function pendingIngest(unique: string) {
  const bytes = await pdfFromPages([{ lines: [
    { text: "INVOICE", x: 50, y: 60, size: 18, bold: true },
    { text: `Invoice number: INV-${unique}`, x: 50, y: 120, size: 10 },
    { text: "Invoice date: 2026-03-14", x: 50, y: 140, size: 10 },
    { text: "Supplier: Queue Test Ltd", x: 50, y: 160, size: 10 },
    { text: "Total due: 125.00 EUR", x: 380, y: 500, size: 10 },
    { text: "Subtotal: 100.00 EUR", x: 380, y: 480, size: 10 },
    { text: "VAT: 25.00 EUR", x: 380, y: 460, size: 10 },
  ] }]);
  return ingestDocument({
    orgId: org.orgId, actorId: org.userId, actorType: "user", fileName: `queue-${unique}.pdf`,
    declaredMime: "application/pdf", bytes, source: "upload", note: "Queue fixture",
  });
}

describe("durable queue and recovery", () => {
  it("leases a job, survives a worker crash and is reclaimed for retry", async () => {
    const ingest = await pendingIngest("Q-1");
    const claimed = await claimNextJob("worker-A");
    expect(claimed?.stage).toBe("inspect");
    expect(claimed?.status).toBe("leased");
    expect(claimed?.attempts).toBe(1);

    // Simulate the worker dying: the lease expires without a completion.
    await run("UPDATE jobs SET lease_until = '2000-01-01T00:00:00.000Z' WHERE id = ?", claimed!.id);
    const reclaimed = await reclaimExpiredLeases("worker-B");
    expect(reclaimed).toBe(1);
    const after = (await one<{ status: string; attempts: number }>("SELECT status, attempts FROM jobs WHERE id = ?", claimed!.id))!;
    expect(after.status).toBe("pending");
    expect(after.attempts).toBe(1);

    const again = await claimNextJob("worker-B");
    expect(again?.id).toBe(claimed!.id);
    expect(again?.attempts).toBe(2);
    // `processOneJob` claims the next pending job itself; the job was already leased above,
    // so release it back to pending to emulate the worker picking it up cleanly.
    await run("UPDATE jobs SET status='pending', worker_id=NULL, lease_until=NULL WHERE id = ?", claimed!.id);
    const outcome = await processOneJob("worker-B", "standalone");
    expect(outcome.outcome).toBe("done");
    const inspectJob = (await one<{ status: string }>("SELECT status FROM jobs WHERE id = ?", claimed!.id))!;
    expect(inspectJob.status).toBe("done");
    const pendingStages = await all<{ stage: string; status: string }>("SELECT stage, status FROM jobs WHERE pipeline_run_id = ? ORDER BY created_at", ingest.pipelineRunId!);
    expect(pendingStages.find((j) => j.stage === "classify")?.status).toBe("pending");
  }, 180_000);

  it("moves a job to dead-letter after exhausting retries and preserves the failure reason", async () => {
    const ingest = await pendingIngest("Q-2");
    const job = (await claimNextJob("worker-C"))!;
    await run("UPDATE jobs SET attempts = max_attempts WHERE id = ?", job.id);
    const refreshed = (await one<typeof job>("SELECT * FROM jobs WHERE id = ?", job.id))!;
    const result = await failJob(refreshed, "Simulated permanent failure");
    expect(result).toBe("dead");
    const dead = (await one<{ status: string; last_error: string }>("SELECT status, last_error FROM jobs WHERE id = ?", job.id))!;
    expect(dead.status).toBe("dead");
    expect(dead.last_error).toContain("Simulated permanent failure");
    const runRow = (await getRun(ingest.pipelineRunId!))!;
    expect(runRow.status).toBe("failed");
    const doc = (await one<{ status: string }>("SELECT status FROM documents WHERE id = ?", ingest.documentId))!;
    expect(doc.status).toBe("failed");
    const attempt = (await one<{ status: string; error: string }>("SELECT status, error FROM job_attempts WHERE job_id = ? ORDER BY attempt_no DESC LIMIT 1", job.id))!;
    expect(attempt.status).toBe("failed");
    expect(attempt.error).toContain("Simulated permanent failure");
  }, 120_000);

  it("retries transient failures with backoff instead of failing immediately", async () => {
    await pendingIngest("Q-3");
    const job = (await claimNextJob("worker-D"))!;
    const outcome = await failJob(job, "Transient OCR error");
    expect(outcome).toBe("retry");
    const row = (await one<{ status: string; run_after: string; last_error: string }>("SELECT status, run_after, last_error FROM jobs WHERE id = ?", job.id))!;
    expect(row.status).toBe("pending");
    expect(new Date(row.run_after).getTime()).toBeGreaterThan(Date.now() - 1000);
    expect(row.last_error).toContain("Transient OCR error");
    const attempts = (await one<{ c: number }>("SELECT COUNT(*) c FROM job_attempts WHERE job_id = ?", job.id))!;
    expect(attempts.c).toBe(1);
  }, 120_000);

  it("cancels a run and stops scheduling further work", async () => {
    const ingest = await pendingIngest("Q-4");
    const claimed = (await claimNextJob("worker-E"))!;
    const result = await cancelPipelineRun(org.orgId, ingest.pipelineRunId!, org.userId);
    expect(result.canceledJobs).toBeGreaterThanOrEqual(0);
    const runRow = (await getRun(ingest.pipelineRunId!))!;
    expect(runRow.status).toBe("canceled");
    const job = (await one<{ cancel_requested: number }>("SELECT cancel_requested FROM jobs WHERE id = ?", claimed.id))!;
    expect(job.cancel_requested).toBe(1);
    // A canceled run must not enqueue downstream stages.
    const complete = await processOneJob("worker-E", "standalone").catch(() => null);
    const jobs = await all<{ stage: string }>("SELECT stage FROM jobs WHERE pipeline_run_id = ?", ingest.pipelineRunId!);
    expect(jobs.map((j) => j.stage)).toEqual(["inspect"]);
    void complete;
  }, 120_000);

  it("keeps completed OCR results when the extraction stage fails permanently", async () => {
    const ingested = await ingest(caseByKey("inv_clean_basic"), org);
    // Force a new run against the live provider without credentials: the extraction stage must fail cleanly.
    const reproc = await reprocessDocument({
      orgId: org.orgId,
      actor: { id: reviewer.id, type: "user", role: "reviewer" },
      docId: ingested.documentId,
      providerKey: "openai",
    });
    await expect(drainRun(reproc.runId, 180_000)).rejects.toThrow(/failed|not configured/i);

    const runRow = (await getRun(reproc.runId))!;
    expect(runRow.status).toBe("failed");
    const extractJob = (await one<{ status: string; last_error: string }>("SELECT status, last_error FROM jobs WHERE pipeline_run_id = ? AND stage = 'extract'", reproc.runId))!;
    expect(extractJob.status).toBe("dead");
    expect(extractJob.last_error).toMatch(/not configured|API key/i);

    // OCR/text layers from the inspect stage remain available for diagnosis and reprocessing.
    const pages = await all<{ text: string }>("SELECT text FROM pages WHERE document_version_id = ?", ingested.versionId);
    expect(pages.length).toBe(1);
    expect(pages[0].text).toContain("INVOICE");
    const failedRun = (await one<{ status: string; error: string }>("SELECT status, error FROM extraction_runs WHERE pipeline_run_id = ?", reproc.runId))!;
    expect(failedRun.status).toBe("failed");
    expect(failedRun.error).toMatch(/not configured|API key/i);
    const doc = (await one<{ status: string }>("SELECT status FROM documents WHERE id = ?", ingested.documentId))!;
    expect(doc.status).toBe("failed");
  }, 240_000);

  it("completes a job idempotently and enqueues the next stage exactly once", async () => {
    const ingest = await pendingIngest("Q-5");
    const job = (await claimNextJob("worker-F"))!;
    expect(await completeJob(job, { nextStage: "classify" })).toBe(true);
    expect(await completeJob(job, { nextStage: "classify" })).toBe(false);
    const classifyJobs = await all<{ id: string }>("SELECT id FROM jobs WHERE pipeline_run_id = ? AND stage = 'classify'", ingest.pipelineRunId!);
    expect(classifyJobs.length).toBe(1);
    const secondClaim = (await claimNextJob("worker-F"))!;
    expect(secondClaim.stage).toBe("classify");
  }, 120_000);

  it("ignores a stale completion from a worker whose lease was reclaimed", async () => {
    const ingest = await pendingIngest("Q-6");
    const stale = (await claimNextJob("worker-stale"))!;
    await run("UPDATE jobs SET lease_until='2000-01-01T00:00:00.000Z' WHERE id=?", stale.id);
    expect(await reclaimExpiredLeases("worker-reclaimer", org.orgId)).toBe(1);
    const renewed = (await claimNextJob("worker-renewed"))!;
    expect(renewed.id).toBe(stale.id);
    expect(renewed.worker_id).toBe("worker-renewed");

    // The zombie worker wakes up and tries to finish: it must not mutate the renewed lease.
    expect(await completeJob(stale, { nextStage: "classify" })).toBe(false);
    expect(await failJob(stale, "stale failure")).toBe("stale");
    const current = (await one<{ status: string; worker_id: string | null; attempts: number }>("SELECT status, worker_id, attempts FROM jobs WHERE id=?", stale.id))!;
    expect(current.status).toBe("leased");
    expect(current.worker_id).toBe("worker-renewed");
    const classifyJobs = await all<{ id: string }>("SELECT id FROM jobs WHERE pipeline_run_id=? AND stage='classify'", ingest.pipelineRunId!);
    expect(classifyJobs).toHaveLength(0);

    expect(await completeJob(renewed, { nextStage: "classify" })).toBe(true);
    expect(await all("SELECT id FROM jobs WHERE pipeline_run_id=? AND stage='classify'", ingest.pipelineRunId!)).toHaveLength(1);
  }, 120_000);

  it("cancels instead of resurrecting a job when an expired leased job is reclaimed", async () => {
    const ingest = await pendingIngest("Q-7");
    const claimed = (await claimNextJob("worker-cancel"))!;
    await cancelPipelineRun(org.orgId, ingest.pipelineRunId!, org.userId);
    await run("UPDATE jobs SET lease_until='2000-01-01T00:00:00.000Z' WHERE id=?", claimed.id);
    expect(await reclaimExpiredLeases("worker-reclaimer-2", org.orgId)).toBe(1);
    const job = (await one<{ status: string; cancel_requested: number }>("SELECT status, cancel_requested FROM jobs WHERE id=?", claimed.id))!;
    expect(job.status).toBe("canceled");
    expect(job.cancel_requested).toBe(1);
    expect(await claimNextJob("worker-next")).toBeNull();
  }, 120_000);
});
