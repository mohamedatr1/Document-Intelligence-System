import { handleCallback } from "@vercel/queue";
import { processQueuedJob } from "@/lib/pipeline/worker";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = handleCallback(
  async (message) => {
    const jobId = typeof (message as { jobId?: unknown })?.jobId === "string" ? (message as { jobId: string }).jobId : null;
    if (!jobId) return;
    await processQueuedJob(jobId);
  },
  {
    visibilityTimeoutSeconds: 300,
    retry: (_error, metadata) => {
      if (metadata.deliveryCount > 5) return { acknowledge: true };
      return { afterSeconds: Math.min(300, 2 ** metadata.deliveryCount * 5) };
    },
  },
);
