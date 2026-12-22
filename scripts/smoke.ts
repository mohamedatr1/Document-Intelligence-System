import { seed } from "../src/lib/db/seed";
import { all, closeDb, one } from "../src/lib/db/client";
import { pdfFromPages, scannedPdfFromPages } from "../src/lib/benchmark/generator";
import { CASES } from "../src/lib/benchmark/cases";
import { ingestDocument } from "../src/lib/ingest/ingest-service";
import { drainRun } from "../src/lib/pipeline/worker";
import { loadPages } from "../src/lib/pipeline/stages";
import { expireStaleJobsForDemo } from "../src/lib/maintenance";

const seeded = await seed();
const org = seeded.orgs.find((o) => o.slug === "northwind")!;
const admin = seeded.users.find((u) => u.orgSlug === "northwind" && u.role === "owner")!;

const scan = process.argv.includes("--scan");
const caseKey = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "inv_clean_basic";
const benchCase = CASES.find((c) => c.key === caseKey);
if (!benchCase) {
  console.error(`Unknown case "${caseKey}". Available: ${CASES.map((c) => c.key).join(", ")}`);
  process.exit(1);
}

const t0 = Date.now();
const bytes = benchCase.scan === "degraded"
  ? await scannedPdfFromPages(benchCase.pages, "degraded")
  : benchCase.scan === "clean" || scan
    ? await scannedPdfFromPages(benchCase.pages, "clean")
    : await pdfFromPages(benchCase.pages);
console.log(`generated synthetic PDF for ${benchCase.key} (${bytes.length} bytes, ${Date.now() - t0}ms)`);

const ingestStart = Date.now();
const ingest = await ingestDocument({
  orgId: org.id,
  actorId: admin.id,
  actorType: "user",
  fileName: `${benchCase.key}.pdf`,
  declaredMime: "application/pdf",
  bytes,
  source: "upload",
  note: "Synthetic document generated for smoke testing.",
});
console.log("ingest", { ...ingest, ms: Date.now() - ingestStart });

if (ingest.pipelineRunId) {
  const runStart = Date.now();
  await drainRun(ingest.pipelineRunId, 240_000);
  console.log(`pipeline finished in ${Date.now() - runStart}ms`);
}

const run = await one<{ id: string; status: string; stage: string | null; provider: string; schema_key: string | null; classification_json: string | null; error: string | null }>(
  "SELECT id, status, stage, provider, schema_key, classification_json, error FROM pipeline_runs WHERE document_version_id = ? ORDER BY created_at DESC LIMIT 1",
  ingest.versionId,
);
const doc = await one<{ title: string; category: string | null; category_confidence: number | null; status: string }>(
  "SELECT title, category, category_confidence, status FROM documents WHERE id = ?",
  ingest.documentId,
);
const pages = await loadPages(ingest.versionId);
const fields = await all<{ field_path: string; value_text: string | null; normalized_text: string | null; confidence: number | null; method: string; evidence_status: string; validation_status: string; status: string }>(
  "SELECT field_path, value_text, normalized_text, confidence, method, evidence_status, validation_status, status FROM extracted_fields WHERE document_version_id = ? ORDER BY field_path",
  ingest.versionId,
);
const validations = await all<{ rule_code: string; severity: string; message: string; passed: number }>(
  "SELECT rule_code, severity, message, passed FROM validation_results WHERE document_version_id = ? ORDER BY severity, rule_code",
  ingest.versionId,
);

console.log("\n=== RUN ===");
console.log({ ...run, classification: run?.classification_json ? JSON.parse(run.classification_json) : null });
console.log("\n=== DOCUMENT ===");
console.log(doc);
console.log("\n=== PAGES ===");
for (const p of pages) console.log({ page: p.pageNo, source: p.source, chars: p.text.length, lines: p.lines.length, confidence: p.confidence });
console.log("\n=== FIELDS ===");
for (const f of fields) console.log(`${f.field_path.padEnd(32)} value=${(f.normalized_text ?? "").padEnd(34)} evidence=${f.evidence_status.padEnd(11)} validation=${f.validation_status.padEnd(8)} status=${f.status}`);
console.log("\n=== VALIDATIONS ===");
for (const v of validations) console.log(`${v.passed ? "PASS" : "FAIL"} ${v.severity.padEnd(7)} ${v.rule_code.padEnd(16)} ${v.message}`);

const expected = JSON.stringify(benchCase.expected.fields);
console.log("\n=== GROUND TRUTH (for manual comparison) ===");
console.log(expected);

const jobs = await all<{ stage: string; status: string; attempts: number; duration_ms: number | null; last_error: string | null }>(
  "SELECT stage, status, attempts, duration_ms, last_error FROM jobs WHERE pipeline_run_id = ? ORDER BY created_at",
  run!.id,
);
console.log("\n=== STAGES ===");
for (const j of jobs) console.log(j);

await expireStaleJobsForDemo();
await closeDb();
