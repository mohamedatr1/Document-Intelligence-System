import { all, db, one } from "../src/lib/db/client";
import { recomputeValidation } from "../src/lib/documents/review-service";

/**
 * Re-run the deterministic validation pass for every live document's latest
 * completed run, so stored validation_results include the passed checks
 * (the Validation tab used to show "no validation results" for clean invoices).
 * No provider/model calls are made. Usage: npx tsx scripts/revalidate-latest.ts [--dry-run] [--force]
 */
const dryRun = process.argv.includes("--dry-run");
const force = process.argv.includes("--force");
const docs = all<{ id: string; org_id: string; title: string }>(
  `SELECT d.id, d.org_id, d.title FROM documents d
   JOIN pipeline_runs r ON r.id = (SELECT id FROM pipeline_runs WHERE document_id = d.id ORDER BY created_at DESC LIMIT 1)
   WHERE d.deleted_at IS NULL AND r.status = 'completed'`,
);

let updated = 0;
let skipped = 0;
for (const doc of docs) {
  const passed = one<{ c: number }>(
    "SELECT COUNT(*) c FROM validation_results WHERE pipeline_run_id = (SELECT id FROM pipeline_runs WHERE document_id = ? ORDER BY created_at DESC LIMIT 1) AND passed = 1",
    doc.id,
  )?.c ?? 0;
  if (passed > 0 && !force) {
    skipped++;
    continue;
  }
  if (dryRun) {
    console.log(`would revalidate: ${doc.title}`);
  } else {
    try {
      recomputeValidation(doc.org_id, doc.id);
      updated++;
    } catch (err) {
      console.log(`skip ${doc.title}: ${(err as Error).message}`);
    }
  }
}
console.log(`${dryRun ? "[dry-run] " : ""}revalidated: ${updated}, already current: ${skipped}`);
db.close();
