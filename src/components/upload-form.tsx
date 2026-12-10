"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

type IngestResult = {
  fileName: string;
  ok: boolean;
  error?: string;
  documentId?: string;
  duplicate?: boolean;
  pipelineRunId?: string | null;
  status?: string;
};

export function UploadForm({ documents }: { documents: { id: string; title: string; version: number }[] }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [note, setNote] = useState("");
  const [newVersionOf, setNewVersionOf] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<IngestResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  function pick(list: FileList | null) {
    if (!list) return;
    const incoming = Array.from(list);
    setFiles((prev) => {
      const map = new Map(prev.map((f) => [`${f.name}:${f.size}`, f]));
      for (const f of incoming) map.set(`${f.name}:${f.size}`, f);
      return [...map.values()].slice(0, 10);
    });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!files.length) {
      setError("Select at least one PDF, PNG or JPEG file");
      return;
    }
    setBusy(true);
    setError(null);
    setResults(null);
    try {
      const form = new FormData();
      for (const file of files) form.append("files", file);
      if (note.trim()) form.append("note", note.trim());
      if (newVersionOf) form.append("newVersionOf", newVersionOf);
      const res = await fetch("/api/documents", { method: "POST", body: form });
      const data = (await res.json()) as { results?: IngestResult[]; error?: { message?: string } };
      if (data.results?.length) {
        setResults(data.results);
        setFiles([]);
        if (inputRef.current) inputRef.current.value = "";
        if (!data.results.some((r) => r.ok)) setError("All files were rejected. See the per-file reason below.");
        router.refresh();
        return;
      }
      if (!res.ok) {
        setError(data.error?.message ?? "Upload failed");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error while uploading");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files); }}
        className={`rounded-lg border-2 border-dashed p-6 text-center transition ${dragging ? "border-accent bg-accent-soft/40" : "border-ink-200 bg-ink-50/50"}`}
      >
        <p className="text-[0.9rem] font-semibold">Drop documents here</p>
        <p className="mt-1 text-[0.78rem] text-ink-500">PDF, PNG or JPEG · up to 25 MB each · maximum 10 files per batch</p>
        <label className="btn mt-3 cursor-pointer">
          Choose files
          <input
            ref={inputRef}
            type="file"
            className="sr-only"
            multiple
            accept="application/pdf,image/png,image/jpeg"
            onChange={(e) => pick(e.target.files)}
          />
        </label>
        {files.length ? (
          <ul className="mx-auto mt-4 max-w-md space-y-1 text-left text-[0.8rem]">
            {files.map((f) => (
              <li key={`${f.name}:${f.size}`} className="flex items-center justify-between gap-3 rounded-md border border-ink-200 bg-white px-2.5 py-1.5">
                <span className="truncate">{f.name}</span>
                <span className="shrink-0 text-ink-400">{(f.size / 1024).toFixed(0)} KB</span>
                <button type="button" className="text-ink-400 hover:text-danger" aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((x) => x !== f))}>✕</button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <label className="block">
          <span className="label">Upload note (optional)</span>
          <input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="e.g. March supplier invoices" />
        </label>
        <label className="block">
          <span className="label">Upload as new version of</span>
          <select className="select" value={newVersionOf} onChange={(e) => setNewVersionOf(e.target.value)}>
            <option value="">New document</option>
            {documents.map((d) => <option key={d.id} value={d.id}>{d.title} (v{d.version})</option>)}
          </select>
          <span className="mt-1 block text-[0.7rem] text-ink-500">A new version requires fresh processing and review. Identical content is refused.</span>
        </label>
      </div>

      {error ? <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}

      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={busy || !files.length}>
          {busy ? "Uploading and queueing…" : `Upload ${files.length || ""} document${files.length === 1 ? "" : "s"}`}
        </button>
        <span className="text-[0.74rem] text-ink-500">Files are hashed, inspected and stored privately. The filename is never trusted.</span>
      </div>

      {results ? (
        <div className="rounded-lg border border-ink-200">
          <table className="table">
            <thead><tr><th>File</th><th>Result</th><th>Document</th></tr></thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.fileName}>
                  <td className="mono">{r.fileName}</td>
                  <td>
                    {r.ok ? (
                      r.duplicate ? <span className="chip chip-blue">Duplicate of existing document</span> : <span className="chip chip-green">Accepted · queued</span>
                    ) : <span className="chip chip-red">{r.error ?? "Rejected"}</span>}
                  </td>
                  <td>{r.documentId ? <Link className="text-accent hover:underline" href={`/documents/${r.documentId}`}>Open document</Link> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </form>
  );
}
