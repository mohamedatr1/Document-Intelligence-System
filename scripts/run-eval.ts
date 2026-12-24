import { runEvaluation } from "../src/lib/evaluation/runner";
import { closeDb, one } from "../src/lib/db/client";
import { seed } from "../src/lib/db/seed";
import { terminateOcrWorker } from "../src/lib/documents/ocr";
import { config, providerStatus } from "../src/lib/config";
import { log } from "../src/lib/observability/logging";

const args = process.argv.slice(2);
const provider = args.find((a) => a.startsWith("--provider="))?.split("=")[1] ?? config.extraction.provider;
const filter = args.find((a) => a.startsWith("--case="))?.split("=")[1];

await seed();
const evalOrg = await one<{ id: string }>("SELECT id FROM orgs WHERE slug = 'eval-lab'");
const evalUser = await one<{ id: string }>("SELECT id FROM users WHERE email = 'system@eval-lab.test'");
if (!evalOrg || !evalUser) throw new Error("Evaluation org/user missing; run npm run seed");

const cases = filter ? (await import("../src/lib/benchmark/cases")).CASES.filter((c) => c.key === filter) : undefined;
if (filter && (!cases || cases.length === 0)) throw new Error(`Unknown case "${filter}"`);

console.log(`Running evaluation with provider "${provider}"${filter ? ` (case ${filter})` : ""}`);
console.log(`Provider status: ${JSON.stringify(providerStatus())}`);

const started = Date.now();
const outcome = await runEvaluation({
  orgId: evalOrg.id,
  actorId: evalUser.id,
  providerKey: provider,
  cases,
  onProgress: (done, total, result) => {
    const acc = (result.metrics.fieldNormalizedAccuracy * 100).toFixed(1);
    console.log(`[${String(done).padStart(2)}/${total}] ${result.caseKey.padEnd(24)} category=${String(result.actualCategory).padEnd(16)} fieldAcc=${acc}%${result.error ? ` ERROR: ${result.error}` : ""}`);
  },
});

console.log("\n=== AGGREGATE METRICS ===");
console.log(JSON.stringify(outcome.metrics, null, 2));
console.log(`\nEval run: ${outcome.evalRunId}`);
console.log(`Dataset: ${outcome.datasetKey} (${outcome.metrics.cases} cases, hash ${outcome.datasetHash.slice(0, 16)}…)`);
console.log(`Report: ${outcome.reportPath}`);
console.log(`Wall time: ${((Date.now() - started) / 1000).toFixed(1)}s`);
if (outcome.failures.length) {
  console.log("\nFailures:");
  for (const f of outcome.failures) console.log(`  - ${f.caseKey}: ${f.error}`);
}

log.info("eval.completed", { evalRunId: outcome.evalRunId, cases: outcome.metrics.cases });
await terminateOcrWorker();
await new Promise((resolve) => setTimeout(resolve, 300));
await closeDb();
process.exit(0);
