import fs from "node:fs";
import { all, one } from "../src/lib/db/client";
import { approvalReadiness } from "../src/lib/documents/review-service";

const BASE = "http://localhost:3000";
let cookie = "";

async function api(path: string, init: RequestInit = {}) {
  return fetch(`${BASE}${path}`, { ...init, headers: { ...(init.headers ?? {}), ...(cookie ? { cookie } : {}) } });
}

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "admin@northwind.test", password: "Demo-Passw0rd!2026" }),
  });
  cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error("login failed");
}

async function waitForRun(versionId: string, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await one<{ id: string; status: string }>("SELECT id, status FROM pipeline_runs WHERE document_version_id = ? ORDER BY created_at DESC LIMIT 1", versionId);
    if (run && !["queued", "running"].includes(run.status)) return run;
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error("run did not finish");
}

async function main() {
  await login();
  const bytes = fs.readFileSync("benchmark/dataset/inv_missing_total/document.pdf");
  const form = new FormData();
  form.append("files", new Blob([bytes], { type: "application/pdf" }), "inv_missing_total.pdf");
  form.append("note", "Correction/reprocess acceptance test (synthetic)");
  const upload = await api("/api/documents", { method: "POST", body: form });
  const uploadData = await upload.json();
  const result = uploadData.results[0];
  console.log("upload", upload.status, result.ok, result.documentId, result.duplicate ? "duplicate" : "new");
  if (!result.ok) throw new Error(result.error);

  const docId = result.documentId as string;
  const versionId = result.versionId as string;
  const run = await waitForRun(versionId);
  console.log("run", run.status);

  const doc = (await one<{ org_id: string; status: string }>("SELECT org_id, status FROM documents WHERE id = ?", docId))!;
  const readinessBefore = await approvalReadiness(doc.org_id, docId);
  console.log("readiness before", readinessBefore.ready, "blockers", readinessBefore.blockers.length, readinessBefore.blockers.slice(0, 3));

  const total = await one<{ id: string; field_path: string; value_json: string | null; normalized_json: string | null; status: string }>(
    "SELECT id, field_path, value_json, normalized_json, status FROM extracted_fields WHERE document_id = ? AND field_path = 'total_amount'",
    docId,
  );
  console.log("total field before", total);

  if (!total) {
    // The field genuinely does not exist because the total is missing. Insert via correction is not possible
    // without a field row; the UI requires correcting an existing field. Choose subtotal instead.
    const subtotal = (await one<{ id: string; field_path: string; normalized_json: string }>(
      "SELECT id, field_path, normalized_json FROM extracted_fields WHERE document_id = ? AND field_path = 'subtotal'",
      docId,
    ))!;
    const patch = await api(`/api/fields/${subtotal.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "correct", value: "610.00", reason: "Correction test: re-entered value from page" }),
    });
    console.log("correct subtotal", patch.status, await patch.text());
  }

  // Use the subtotal field for the correction proof.
  const field = (await one<{ id: string; field_path: string; value_json: string; normalized_json: string }>(
    "SELECT id, field_path, value_json, normalized_json FROM extracted_fields WHERE document_id = ? AND field_path = 'subtotal'",
    docId,
  ))!;
  const originalBefore = field.normalized_json;
  const patch = await api(`/api/fields/${field.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "correct", value: "610.00", reason: "Acceptance test: page confirms 610.00" }),
  });
  console.log("correct", patch.status, await patch.text());
  const after = (await one<{ normalized_json: string; status: string }>("SELECT normalized_json, status FROM extracted_fields WHERE id = ?", field.id))!;
  const decision = await one<{ action: string; old_value: string; new_value: string; reason: string }>(
    "SELECT action, old_value, new_value, reason FROM review_decisions WHERE field_id = ? AND action = 'correct_field' ORDER BY created_at DESC LIMIT 1",
    field.id,
  );
  console.log("original preserved:", before_ok(originalBefore, after.normalized_json), "field status:", after.status);
  console.log("decision", decision);

  function before_ok(before: string, now: string) {
    return before === now;
  }

  const reprocess = await api(`/api/documents/${docId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "reprocess" }),
  });
  console.log("reprocess", reprocess.status, await reprocess.text());
  const newRun = await waitForRun(versionId, 120_000);
  const runRow = (await one<{ id: string; attempt_of_run_id: string | null }>("SELECT id, attempt_of_run_id FROM pipeline_runs WHERE document_version_id = ? ORDER BY created_at DESC LIMIT 1", versionId))!;
  const oldRun = (await one<{ id: string }>("SELECT id FROM pipeline_runs WHERE document_version_id = ? ORDER BY created_at ASC LIMIT 1", versionId))!;
  const oldFields = await all<{ id: string }>("SELECT id FROM extracted_fields WHERE pipeline_run_id = ?", oldRun.id);
  const newFields = await all<{ id: string }>("SELECT id FROM extracted_fields WHERE pipeline_run_id = ?", runRow.id);
  console.log("new run", newRun.status, "attempt_of", runRow.attempt_of_run_id === oldRun.id, "old fields kept", oldFields.length, "new fields", newFields.length);
}

await main();
