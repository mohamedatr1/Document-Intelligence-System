export const PIPELINE_QUEUE_TOPIC = "docintel-pipeline";

/**
 * On Vercel, queue messages are delivered to the pipeline consumer route. Local
 * development and tests use the in-process worker/drain loop instead.
 */
export function queueTransportEnabled(): boolean {
  if (process.env.DOC_INTEL_QUEUE_MODE === "inline") return false;
  if (process.env.DOC_INTEL_QUEUE_MODE === "vercel") return true;
  return process.env.VERCEL === "1";
}

export async function publishJob(jobId: string, opts: { delaySeconds?: number; idempotencyKey?: string } = {}): Promise<void> {
  if (!queueTransportEnabled()) return;
  const { send } = await import("@vercel/queue");
  try {
    await send(PIPELINE_QUEUE_TOPIC, { jobId }, {
      ...(opts.delaySeconds && opts.delaySeconds > 0 ? { delaySeconds: Math.min(7 * 24 * 3600, Math.ceil(opts.delaySeconds)) } : {}),
      ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
    });
  } catch (err) {
    // Queue publish failures must be visible; the job row remains pending so a later
    // upload/reclaim/cron can re-drive it instead of silently losing the document.
    console.error(JSON.stringify({
      ts: new Date().toISOString(), level: "error", event: "queue.publish_failed",
      jobId, error: err instanceof Error ? err.message : String(err),
    }));
    throw err;
  }
}
