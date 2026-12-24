export async function register(): Promise<void> {
  // Instrumentation is bundled for both runtimes; keep Node-only modules behind a dynamic import.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  try {
    const { config } = await import("@/lib/config");
    if (!config.worker.enabled || process.env.VERCEL === "1") {
      const { log } = await import("@/lib/observability/logging");
      log.info("worker.disabled", { reason: process.env.VERCEL === "1" ? "vercel-queue-mode" : "DOC_INTEL_EMBEDDED_WORKER=false" });
      return;
    }
    const { startEmbeddedWorker } = await import("@/lib/pipeline/worker");
    startEmbeddedWorker();
  } catch (err) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), level: "error", event: "worker.start_failed", error: (err as Error).message }));
  }
}
