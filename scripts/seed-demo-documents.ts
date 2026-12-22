import { assertDemoSeedAllowed, seed } from "../src/lib/db/seed";
import { one, run } from "../src/lib/db/client";
import { CASES, type BenchCase } from "../src/lib/benchmark/cases";
import { pdfFromPages, scannedPdfFromPages } from "../src/lib/benchmark/generator";
import { ingestDocument } from "../src/lib/ingest/ingest-service";
import { drainRun } from "../src/lib/pipeline/worker";
import { terminateOcrWorker } from "../src/lib/documents/ocr";
import { closeDb } from "../src/lib/db/client";

try {
  assertDemoSeedAllowed();
} catch (err) {
  console.error(err instanceof Error ? err.message : "Demo seeding is disabled");
  process.exit(2);
}

const seeder = await seed();
const org = seeder.orgs.find((o) => o.slug === "northwind")!;
const admin = seeder.users.find((u) => u.orgSlug === "northwind" && u.role === "owner")!;
const reviewer = seeder.users.find((u) => u.orgSlug === "northwind" && u.role === "reviewer")!;

const demoCases = ["inv_german", "inv_scanned_clean", "inv_prompt_injection", "contract_clean", "unknown_memo"];

console.log("Seeding synthetic demonstration documents (clearly labelled; no real business data).");

for (const key of demoCases) {
  const benchCase = CASES.find((c) => c.key === key) as BenchCase;
  const exists = await one<{ id: string }>(
    "SELECT id FROM documents WHERE org_id = ? AND original_filename LIKE ? AND deleted_at IS NULL LIMIT 1",
    org.id, `SYNTHETIC-${key}%`,
  );
  if (exists) {
    console.log(`  - ${key}: already present`);
    continue;
  }
  const bytes = benchCase.scan === "degraded"
    ? await scannedPdfFromPages(benchCase.pages, "degraded", benchCase.key)
    : benchCase.scan === "clean"
      ? await scannedPdfFromPages(benchCase.pages, "clean", benchCase.key)
      : await pdfFromPages(benchCase.pages);
  const ingest = await ingestDocument({
    orgId: org.id,
    actorId: admin.id,
    actorType: "user",
    fileName: `SYNTHETIC-${benchCase.key}.pdf`,
    declaredMime: "application/pdf",
    bytes,
    source: "api",
    note: `[SYNTHETIC DEMO] Generated sample used to demonstrate review workflows. No real data. demo:${key}`,
  });
  if (ingest.pipelineRunId) await drainRun(ingest.pipelineRunId, 300_000);
  console.log(`  - ${key}: ${ingest.documentId}`);
}

// Leave one document partially reviewed so the queue/approval gate is visible on first launch.
const target = await one<{ id: string }>("SELECT id FROM documents WHERE org_id = ? AND original_filename LIKE 'SYNTHETIC-inv_german%' LIMIT 1", org.id);
if (target) {
  const field = await one<{ id: string }>(
    "SELECT f.id FROM extracted_fields f JOIN pipeline_runs r ON r.id = f.pipeline_run_id WHERE f.document_id = ? AND f.field_path = 'supplier_name' AND f.status != 'approved' LIMIT 1",
    target.id,
  );
  if (field) {
    const already = await one<{ c: number }>("SELECT COUNT(*) c FROM review_decisions WHERE field_id = ? AND action = 'approve_field'", field.id);
    if (!already?.c) {
      const now = new Date().toISOString();
      const doc = (await one<{ current_version_id: string }>("SELECT current_version_id FROM documents WHERE id = ?", target.id))!;
      await run("UPDATE extracted_fields SET status='approved', updated_at=? WHERE id=?", now, field.id);
      await run(
        `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, field_id, reviewer_id, action, old_value, new_value, reason, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        `rev_demo_${Date.now()}`, org.id, target.id, doc.current_version_id, field.id, reviewer.id, "approve_field",
        "Süddeutsche Präzisionsteile GmbH", "Süddeutsche Präzisionsteile GmbH", "Demo approval: supplier verified against the page", now,
      );
    }
  }
}

console.log("\nDemo data ready. Sign in as reviewer@northwind.test (password Demo-Passw0rd!2026).");
await terminateOcrWorker();
await closeDb();
process.exit(0);
