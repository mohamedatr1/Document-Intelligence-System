"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { StatusBadge } from "@/components/status-badge";
import { formatDateTime } from "@/components/ui";

export type LibraryRow = {
  id: string;
  title: string;
  original_filename: string;
  status: string;
  category: string | null;
  page_count: number | null;
  fields_total: number;
  open_errors: number;
  created_at: string;
  updated_at: string;
  duplicate_of_document_id: string | null;
};

export function LibraryTable({ rows, canReprocess, canDelete }: { rows: LibraryRow[]; canReprocess: boolean; canDelete: boolean }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  };
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)));

  async function runAction(action: "reprocess" | "delete") {
    if (!selected.size) return;
    if (action === "delete" && !confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(action);
    setMessage(null);
    try {
      const res = await fetch("/api/documents/bulk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ids: [...selected] }),
      });
      const data = (await res.json().catch(() => null)) as { results?: { ok: boolean; error?: string }[]; error?: { message?: string } } | null;
      if (!res.ok) {
        setMessage(data?.error?.message ?? "Bulk action failed");
        return;
      }
      const failed = (data?.results ?? []).filter((r) => !r.ok);
      setMessage(failed.length ? `${failed.length} of ${selected.size} failed: ${failed[0]?.error ?? ""}` : `${selected.size} document(s) ${action === "delete" ? "deleted" : "queued for reprocessing"}.`);
      setSelected(new Set());
      setConfirmDelete(false);
      router.refresh();
    } catch {
      setMessage("Network error while running the bulk action. Please retry.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-2">
        <p className="text-[0.75rem] text-ink-500">{selected.size ? `${selected.size} selected` : `${rows.length} shown`}</p>
        <div className="flex flex-wrap items-center gap-2">
          {canReprocess ? (
            <button type="button" className="btn btn-sm" disabled={!selected.size || busy !== null} onClick={() => runAction("reprocess")}>
              {busy === "reprocess" ? "Queueing…" : "Reprocess selected"}
            </button>
          ) : null}
          {canDelete ? (
            <button type="button" className={`btn btn-sm ${confirmDelete ? "btn-danger" : ""}`} disabled={!selected.size || busy !== null} onClick={() => runAction("delete")}>
              {busy === "delete" ? "Deleting…" : confirmDelete ? "Confirm delete" : "Delete selected"}
            </button>
          ) : null}
          {confirmDelete ? <button type="button" className="btn btn-sm" onClick={() => setConfirmDelete(false)}>Cancel</button> : null}
        </div>
      </div>
      {message ? <p role="status" className="border-b border-ink-100 bg-ink-50 px-4 py-2 text-[0.76rem] text-ink-700">{message}</p> : null}

      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th className="w-8">
                <input type="checkbox" aria-label="Select all documents on this page" checked={allSelected} onChange={toggleAll} />
              </th>
              <th>Document</th>
              <th>Category</th>
              <th>Status</th>
              <th>Fields</th>
              <th>Errors</th>
              <th>Pages</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-ink-500">No documents match these filters.</td></tr>
            ) : rows.map((doc) => (
              <tr key={doc.id}>
                <td><input type="checkbox" aria-label={`Select ${doc.title}`} checked={selected.has(doc.id)} onChange={() => toggle(doc.id)} /></td>
                <td>
                  <Link href={`/documents/${doc.id}`} className="font-medium hover:underline">{doc.title}</Link>
                  <p className="text-[0.7rem] text-ink-400">{doc.original_filename}</p>
                  {doc.duplicate_of_document_id ? <span className="chip chip-blue mt-1">deduplicated upload</span> : null}
                </td>
                <td className="capitalize">{doc.category ?? "—"}</td>
                <td><StatusBadge status={doc.status} /></td>
                <td className="tabular">{doc.fields_total}</td>
                <td className={doc.open_errors > 0 ? "font-semibold text-danger" : "text-ink-400"}>{doc.open_errors}</td>
                <td className="tabular">{doc.page_count ?? "—"}</td>
                <td className="whitespace-nowrap text-ink-500">{formatDateTime(doc.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
