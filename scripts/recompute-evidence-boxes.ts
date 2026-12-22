import { all, closeDb, run } from "../src/lib/db/client";
import { boxForRange, locateSnippet } from "../src/lib/documents/layout";
import { loadPages } from "../src/lib/pipeline/stages";

/**
 * Recompute stored evidence highlight boxes from the persisted text layer.
 *
 * Earlier builds double-counted line offsets when slicing spans, which made the
 * viewer's green highlight fall back to whole-line boxes or land on the wrong
 * column. Extraction boxes are stored in field_evidence.bbox_json, so existing
 * rows keep the old geometry until recomputed. This script replays the current
 * locator over the stored page text; it makes no provider/model calls.
 *
 * Usage: npx tsx scripts/recompute-evidence-boxes.ts [--dry-run]
 */

const dryRun = process.argv.includes("--dry-run");

type EvRow = {
  id: string;
  document_version_id: string;
  page_no: number;
  snippet: string;
  method: string;
  bbox_json: string | null;
  value_text: string | null;
};

const rows = await all<EvRow>(
  `SELECT e.id, e.document_version_id, e.page_no, e.snippet, e.method, e.bbox_json, f.value_text
   FROM field_evidence e
   JOIN extracted_fields f ON f.id = e.field_id
   WHERE e.page_no IS NOT NULL`,
);

let same = 0;
let changed = 0;
let unfound = 0;
let updated = 0;
const samples: string[] = [];

for (const row of rows) {
  const pages = await loadPages(row.document_version_id);
  const page = pages.find((p) => p.pageNo === row.page_no);
  if (!page) {
    unfound++;
    continue;
  }
  const found = locateSnippet([page], row.snippet);
  if (!found) {
    unfound++;
    continue;
  }
  let bbox = found.bbox;

  // Rule-extracted evidence was narrowed to its matched value on extraction; replay that
  // when the raw value still appears inside the located quote.
  if (row.method === "rule" && row.value_text) {
    const value = row.value_text.trim();
    if (value.length >= 2) {
      const local = found.pageText.text.toLowerCase().indexOf(value.toLowerCase(), found.charStart);
      if (local >= 0 && local < found.charEnd) {
        bbox = boxForRange(found.pageText, local, local + value.length) ?? bbox;
      }
    }
  }

  if (!bbox) {
    unfound++;
    continue;
  }
  const next = JSON.stringify(bbox);
  if (next === row.bbox_json) {
    same++;
    continue;
  }
  changed++;
  if (samples.length < 8) samples.push(`${row.id}: ${row.bbox_json} -> ${next}  [${row.snippet.slice(0, 50)}]`);
  if (!dryRun) {
    await run("UPDATE field_evidence SET bbox_json = ?, char_start = ?, char_end = ? WHERE id = ?", next, found.charStart, found.charEnd, row.id);
    updated++;
  }
}

console.log(`${dryRun ? "[dry-run] " : ""}evidence rows: ${rows.length}, unchanged: ${same}, ${dryRun ? "would change" : "changed"}: ${changed}, not located: ${unfound}`);
for (const s of samples) console.log("  ", s);
if (!dryRun) console.log(`updated ${updated} rows`);
await closeDb();
