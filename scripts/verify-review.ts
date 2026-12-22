import { all, one, run } from "../src/lib/db/client";

const BASE = "http://localhost:3000";
const DOC_ID = process.argv[2] ?? "doc_497749a09fd7ffc888c57835";

let cookie = "";

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), ...(cookie ? { cookie } : {}) },
    redirect: "manual",
  });
  return res;
}

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "admin@northwind.test", password: "Demo-Passw0rd!2026" }),
  });
  if (!res.ok) throw new Error(`login failed ${res.status}`);
  const setCookie = res.headers.get("set-cookie") ?? "";
  cookie = setCookie.split(";")[0];
  console.log("login ok");
}

async function cleanupDuplicateTestDocs() {
  const docs = await all<{ id: string; title: string }>("SELECT id, title FROM documents WHERE title = 'inv clean basic' OR title = 'document'");
  for (const d of docs) {
    if (d.id === DOC_ID) continue;
    await run("DELETE FROM documents WHERE id = ?", d.id);
  }
  console.log("removed", docs.filter((d) => d.id !== DOC_ID).length, "old smoke documents");
}

async function main() {
  await login();
  await cleanupDuplicateTestDocs();

  const doc = await one<{ id: string; title: string; status: string }>("SELECT id, title, status FROM documents WHERE id = ?", DOC_ID);
  if (!doc) throw new Error("target document missing");
  console.log("document", doc.title, doc.status);

  const r = await api(`/api/health`);
  console.log("health", r.status, (await r.json()).queue);

  // Approving before required fields are approved must fail with blockers.
  let res = await api(`/api/documents/${DOC_ID}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "approve" }),
  });
  console.log("premature approval", res.status, (await res.json()).error?.message);

  const required = await all<{ id: string; field_path: string }>(
    "SELECT id, field_path FROM extracted_fields WHERE document_id = ? AND is_required = 1 AND status != 'approved'",
    DOC_ID,
  );
  for (const field of required) {
    const rres = await api(`/api/fields/${field.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve", reason: "Verified against the page during acceptance test" }),
    });
    console.log("approve field", field.field_path, rres.status, (await rres.json()).status ?? "");
  }

  res = await api(`/api/documents/${DOC_ID}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "approve", note: "Acceptance test approval" }),
  });
  console.log("document approval", res.status, JSON.stringify(await res.json()));

  const exportJson = await api(`/api/documents/${DOC_ID}/export?format=json`);
  const payload = await exportJson.json();
  console.log("export json", exportJson.status, "fields", payload.fields?.length, "snapshot", payload.approval?.snapshotHash?.slice(0, 12));
  const exportCsv = await api(`/api/documents/${DOC_ID}/export?format=csv`);
  console.log("export csv", exportCsv.status, "bytes", (await exportCsv.text()).length);

  const approved = await one<{ status: string; approved_at: string | null }>("SELECT status, approved_at FROM documents WHERE id = ?", DOC_ID);
  const approval = await one<{ snapshot_hash: string }>("SELECT snapshot_hash FROM approvals WHERE document_id = ?", DOC_ID);
  console.log("db state", approved, approval?.snapshot_hash.slice(0, 12));
}

await main();
