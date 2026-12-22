function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const base = (arg("--url") ?? "https://documents.mbattari.com").replace(/\/$/, "");
const requests = Math.max(1, Number(arg("--requests") ?? "50"));
const concurrency = Math.max(1, Math.min(requests, Number(arg("--concurrency") ?? "10")));
const paths = ["/api/health/live", "/api/health/ready", "/login", "/register", "/forgot-password"];

async function hit(index: number): Promise<{ ok: boolean; ms: number; status: number; path: string }> {
  const path = paths[index % paths.length];
  const started = performance.now();
  try {
    const res = await fetch(base + path, { redirect: "manual", headers: { "user-agent": "docintel-load-smoke/1.0" } });
    return { ok: res.status < 500, ms: performance.now() - started, status: res.status, path };
  } catch {
    return { ok: false, ms: performance.now() - started, status: 0, path };
  }
}

async function main() {
  const results: { ok: boolean; ms: number; status: number; path: string }[] = [];
  let next = 0;
  async function worker() {
    while (next < requests) {
      const i = next++;
      results.push(await hit(i));
    }
  }
  const started = performance.now();
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedMs = performance.now() - started;
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const p = (q: number) => latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))] ?? 0;
  const byStatus: Record<string, number> = {};
  for (const r of results) byStatus[String(r.status)] = (byStatus[String(r.status)] ?? 0) + 1;
  const failures = results.filter((r) => !r.ok);
  const summary = {
    url: base,
    requests,
    concurrency,
    failures: failures.length,
    byStatus,
    p50Ms: Math.round(p(0.5)),
    p95Ms: Math.round(p(0.95)),
    maxMs: Math.round(latencies[latencies.length - 1] ?? 0),
    totalMs: Math.round(elapsedMs),
    requestsPerSecond: Number((requests / (elapsedMs / 1000)).toFixed(2)),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failures.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
