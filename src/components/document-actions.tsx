"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Props = {
  docId: string;
  docStatus: string;
  ready: boolean;
  canReview: boolean;
  canAdmin: boolean;
  activeRunId: string | null;
  approved: boolean;
};

const CATEGORIES = [
  ["", "Keep detected category"],
  ["invoice", "Invoice"],
  ["receipt", "Receipt"],
  ["purchase_order", "Purchase order"],
  ["contract", "Contract"],
  ["registration_form", "Registration form"],
  ["generic", "General document"],
];

export function DocumentActions({ docId, docStatus, ready, canReview, canAdmin, activeRunId, approved }: Props) {
  const router = useRouter();
  const [panel, setPanel] = useState<null | "approve" | "changes" | "reprocess" | "note">(null);
  const [note, setNote] = useState("");
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function post(body: Record<string, unknown>, path = `/api/documents/${docId}`) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { error?: { message?: string; details?: { blockers?: string[] } } } | null;
      if (!res.ok) {
        const blockers = data?.error?.details?.blockers;
        setError(blockers?.length ? `${data?.error?.message}: ${blockers[0]}` : data?.error?.message ?? "Action failed");
        return;
      }
      setPanel(null);
      setNote("");
      router.refresh();
    } catch {
      setError("Network error while saving. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${docId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(data?.error?.message ?? "Delete failed");
        return;
      }
      router.push("/documents");
      router.refresh();
    } catch {
      setError("Network error while deleting. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-full">
      <div className="flex flex-wrap items-center gap-2">
        {canReview && docStatus === "approved" ? (
          <button type="button" className="btn" disabled={busy} onClick={() => post({ action: "reopen", note: note || "Reopened for further review" })}>Reopen review</button>
        ) : null}
        {canReview && docStatus !== "approved" ? (
          <button type="button" className="btn btn-accent" onClick={() => setPanel(panel === "approve" ? null : "approve")} aria-expanded={panel === "approve"}>
            Approve document
          </button>
        ) : null}
        {canReview ? (
          <>
            <button type="button" className="btn" onClick={() => setPanel(panel === "changes" ? null : "changes")} aria-expanded={panel === "changes"}>Request changes</button>
            <button type="button" className="btn" onClick={() => setPanel(panel === "note" ? null : "note")} aria-expanded={panel === "note"}>Add note</button>
            <button type="button" className="btn" onClick={() => setPanel(panel === "reprocess" ? null : "reprocess")} aria-expanded={panel === "reprocess"}>Reprocess</button>
          </>
        ) : null}
        {activeRunId ? <button type="button" className="btn btn-danger" disabled={busy} onClick={() => post({ action: "cancel", runId: activeRunId })}>Cancel run</button> : null}
        {approved ? (
          <>
            <Link className="btn" href={`/api/documents/${docId}/export?format=json`}>Export JSON</Link>
            <Link className="btn" href={`/api/documents/${docId}/export?format=csv`}>Export CSV</Link>
          </>
        ) : null}
        {canAdmin ? (
          <button type="button" className={`btn ${confirmDelete ? "btn-danger" : ""}`} disabled={busy} onClick={remove}>
            {confirmDelete ? "Confirm delete" : "Delete"}
          </button>
        ) : null}
      </div>

      {panel ? (
        <div className="mt-3 rounded-lg border border-ink-200 bg-white p-3">
          {error ? <p role="alert" className="mb-2 rounded bg-danger-soft px-2 py-1 text-[0.76rem] text-danger">{error}</p> : null}

          {panel === "approve" ? (
            <div>
              <p className="text-[0.8rem] text-ink-600">
                {ready
                  ? "All required fields are approved and no blocking rules remain. Approval creates a signed snapshot of values and evidence references."
                  : "Approval is blocked until the blockers in the review panel are resolved. The server enforces this gate."}
              </p>
              <label className="mt-2 block">
                <span className="label">Approval note (optional)</span>
                <input className="input" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
              </label>
              <div className="mt-2 flex gap-2">
                <button type="button" className="btn btn-accent" disabled={busy} onClick={() => post({ action: "approve", note })}>{busy ? "Approving…" : "Confirm approval"}</button>
                <button type="button" className="btn" onClick={() => setPanel(null)}>Cancel</button>
              </div>
            </div>
          ) : null}

          {panel === "changes" ? (
            <div>
              <label className="block">
                <span className="label">What needs to change?</span>
                <input className="input" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="Explain the required correction" />
              </label>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary" disabled={busy || note.trim().length < 3} onClick={() => post({ action: "request_changes", note })}>Send back for changes</button>
                <button type="button" className="btn btn-danger" disabled={busy || note.trim().length < 3} onClick={() => post({ action: "reject", note })}>Reject document</button>
                <button type="button" className="btn" onClick={() => setPanel(null)}>Cancel</button>
              </div>
            </div>
          ) : null}

          {panel === "note" ? (
            <div>
              <label className="block">
                <span className="label">Review note</span>
                <input className="input" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
              </label>
              <div className="mt-2 flex gap-2">
                <button type="button" className="btn btn-primary" disabled={busy || note.trim().length < 3} onClick={() => post({ action: "note", note }, `/api/documents/${docId}/note`)}>Save note</button>
                <button type="button" className="btn" onClick={() => setPanel(null)}>Cancel</button>
              </div>
            </div>
          ) : null}

          {panel === "reprocess" ? (
            <div>
              <p className="text-[0.8rem] text-ink-600">Reprocessing creates a new pipeline run and a new extraction result. Previous runs, fields and evidence remain available for audit; they are never silently overwritten.</p>
              <label className="mt-2 block">
                <span className="label">Category override</span>
                <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
                  {CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <div className="mt-2 flex gap-2">
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => post({ action: "reprocess", category: category || undefined })}>{busy ? "Queueing…" : "Start new run"}</button>
                <button type="button" className="btn" onClick={() => setPanel(null)}>Cancel</button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {confirmDelete && !panel ? (
        <p className="mt-2 text-[0.74rem] text-danger">Deleting is a soft delete: the record is hidden and processing is stopped. Press delete again to confirm.</p>
      ) : null}
    </div>
  );
}
