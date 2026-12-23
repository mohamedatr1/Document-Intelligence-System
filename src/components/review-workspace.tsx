"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { StatusBadge } from "@/components/status-badge";
import { TablePreviewPanel } from "@/components/table-preview";
import { ProgressBar, formatPercent } from "@/components/ui";
import type { TablePreview } from "@/lib/documents/table";

export type WorkspaceField = {
  id: string;
  path: string;
  label: string;
  groupKey: string | null;
  dataType: string;
  valueText: string;
  originalText: string;
  corrected: boolean;
  confidence: number | null;
  method: string;
  evidenceStatus: string;
  validationStatus: string;
  status: string;
  isRequired: boolean;
  evidence: { pageNo: number | null; snippet: string; bbox: { x: number; y: number; w: number; h: number } | null; verified: boolean; sourceKind: string }[];
  issues: { rule: string; message: string; severity: string }[];
  correctionReason: string | null;
  correctedBy: string | null;
};

export type WorkspacePage = {
  pageNo: number;
  width: number;
  height: number;
  textSource: string;
  ocrConfidence: number | null;
  text: string;
  hasImage: boolean;
  table?: TablePreview | null;
};

type Props = {
  docId: string;
  versionId: string;
  pages: WorkspacePage[];
  fields: WorkspaceField[];
  canReview: boolean;
  docStatus: string;
  readiness: { ready: boolean; blockers: string[]; warnings: string[]; requiredTotal: number; requiredApproved: number };
};

type Filter = "all" | "review" | "issues" | "approved";

export function ReviewWorkspace({ docId, versionId, pages, fields, canReview, docStatus, readiness }: Props) {
  const router = useRouter();
  const firstActionable = fields.find((f) => f.status !== "approved" && f.status !== "rejected") ?? fields[0];
  const [selectedId, setSelectedId] = useState<string | null>(firstActionable?.id ?? null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [pageNo, setPageNo] = useState<number>(pages[0]?.pageNo ?? 1);
  const [zoom, setZoom] = useState(1);
  const [showAllEvidence, setShowAllEvidence] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<"approve" | "correct" | "reject" | null>(null);
  const [correction, setCorrection] = useState("");
  const [reason, setReason] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);

  const selected = fields.find((f) => f.id === selectedId) ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return fields.filter((f) => {
      if (filter === "review" && !["needs_review", "extracted"].includes(f.status)) return false;
      if (filter === "issues" && f.issues.length === 0 && f.evidenceStatus === "supported") return false;
      if (filter === "approved" && f.status !== "approved") return false;
      if (q && !`${f.label} ${f.path} ${f.valueText}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [fields, filter, query]);

  const evidenceBoxes = useMemo(() => {
    if (!showAllEvidence) {
      return selected?.evidence.filter((e) => e.pageNo === pageNo && e.bbox).map((e) => ({ ...e, label: selected.label })) ?? [];
    }
    return fields.flatMap((f) => f.evidence.filter((e) => e.pageNo === pageNo && e.bbox).map((e) => ({ ...e, label: f.label })));
  }, [selected, fields, pageNo, showAllEvidence]);

  function selectField(field: WorkspaceField) {
    setSelectedId(field.id);
    const firstEvidence = field.evidence.find((e) => e.pageNo && e.bbox);
    if (firstEvidence?.pageNo) setPageNo(firstEvidence.pageNo);
    setAction(null);
    setError(null);
    setCorrection(field.valueText === "—" ? "" : field.valueText);
    setReason("");
  }

  async function submitFieldAction(kind: "approve" | "correct" | "reject") {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/fields/${selected.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: kind,
          value: kind === "correct" ? correction : undefined,
          reason: kind === "correct" ? reason : reason || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as { error?: { message?: string; details?: unknown } } | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "Action failed");
        return;
      }
      setAction(null);
      router.refresh();
    } catch {
      setError("Network error while saving this field. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  const page = pages.find((p) => p.pageNo === pageNo) ?? pages[0];
  const pageCount = pages.length;

  const tableHighlights = useMemo(() => {
    if (!page?.table) return [];
    const source = showAllEvidence
      ? fields.flatMap((field) => field.evidence)
      : selected?.evidence ?? [];
    return source
      .filter((evidence) => evidence.pageNo === page.pageNo)
      .map((evidence) => ({ snippet: evidence.snippet, bbox: evidence.bbox }));
  }, [page, selected, fields, showAllEvidence]);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <section aria-label="Document viewer" className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-3 py-2">
          <div className="flex items-center gap-1">
            <button type="button" className="btn btn-sm" onClick={() => setPageNo((p) => Math.max(1, p - 1))} disabled={pageNo <= 1} aria-label="Previous page">←</button>
            <span className="px-2 text-[0.78rem] tabular">Page {pageNo} / {pageCount || 1}</span>
            <button type="button" className="btn btn-sm" onClick={() => setPageNo((p) => Math.min(pageCount, p + 1))} disabled={pageNo >= pageCount} aria-label="Next page">→</button>
          </div>
          <div className="flex items-center gap-1">
            {page?.hasImage ? (
              <>
                <button type="button" className="btn btn-sm" onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))} aria-label="Zoom out">−</button>
                <span className="w-12 text-center text-[0.74rem] tabular">{Math.round(zoom * 100)}%</span>
                <button type="button" className="btn btn-sm" onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100))} aria-label="Zoom in">+</button>
                <button type="button" className={`btn btn-sm ${showAllEvidence ? "btn-primary" : ""}`} onClick={() => setShowAllEvidence((v) => !v)} aria-pressed={showAllEvidence}>
                  All evidence
                </button>
              </>
            ) : page?.table ? (
              <>
                <span className="chip chip-neutral">Table view</span>
                <button type="button" className={`btn btn-sm ${showAllEvidence ? "btn-primary" : ""}`} onClick={() => setShowAllEvidence((v) => !v)} aria-pressed={showAllEvidence}>
                  All evidence
                </button>
              </>
            ) : (
              <span className="chip chip-neutral">Text view</span>
            )}
          </div>
        </div>

        <div className="max-h-[72vh] overflow-auto bg-[#e9e8e3] p-4" tabIndex={0} aria-label="Scrollable document pages">
          {page ? (
            page.hasImage ? (
              <div className="mx-auto doc-page relative bg-white" style={{ width: `${zoom * 100}%`, maxWidth: zoom <= 1 ? "100%" : "none" }}>
                {evidenceBoxes.map((box, i) => (
                  <span
                    key={`${box.label}-${i}`}
                    className="pointer-events-none absolute rounded-[2px] border-2 border-[#1f6f5c] bg-[#1f6f5c]/15"
                    style={{ left: `${(box.bbox!.x) * 100}%`, top: `${(box.bbox!.y) * 100}%`, width: `${box.bbox!.w * 100}%`, height: `${box.bbox!.h * 100}%` }}
                    title={box.label}
                  >
                    <span className="absolute -left-1 -top-1 h-2.5 w-2.5 rounded-full bg-[#1f6f5c] ring-2 ring-white shadow" />
                  </span>
                ))}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/documents/${docId}/pages/${page.pageNo}/image?v=${versionId}`}
                  alt={`Page ${page.pageNo} of the document`}
                  className="block h-auto w-full select-none"
                  draggable={false}
                />
              </div>
            ) : page.table ? (
              <div className="mx-auto w-full max-w-5xl">
                <TablePreviewPanel table={page.table} highlights={tableHighlights} />
              </div>
            ) : (
              <div className="mx-auto w-full max-w-4xl rounded-md border border-ink-200 bg-white p-4">
                <p className="mb-2 text-[0.7rem] font-semibold uppercase tracking-wider text-ink-400">
                  {page.textSource === "tabular" ? "Parsed table preview" : "Extracted text preview"}
                </p>
                <pre className="whitespace-pre-wrap break-words font-mono text-[0.78rem] leading-relaxed text-ink-800">{page.text || "No text was extracted from this page."}</pre>
              </div>
            )
          ) : (
            <p className="p-8 text-center text-[0.85rem] text-ink-500">No rendered pages are available for this version.</p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 px-3 py-2 text-[0.72rem] text-ink-500">
          <span>
            {page ? `${page.table ? (page.table.format === "xlsx" ? "Spreadsheet (direct parse)" : "Delimited table (direct parse)") : page.textSource === "ocr" ? "OCR text layer" : page.textSource === "pdf_text" ? "Digital text layer" : page.textSource === "tabular" ? "Tabular data (direct parse)" : "No text layer"}${page.ocrConfidence !== null ? ` · OCR confidence ${Math.round(page.ocrConfidence)}%` : ""}` : "—"}
          </span>
          <Link className="font-semibold text-accent hover:underline" href={`/api/documents/${docId}/file?v=${versionId}`} target="_blank" rel="noreferrer">
            Open original file
          </Link>
        </div>
      </section>

      <div className="space-y-4">
        <section className={`card p-4 ${readiness.ready ? "border-[#bfdccf]" : ""}`} aria-label="Approval readiness">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="section-title">Approval gate</h2>
              <p className="mt-0.5 text-[0.75rem] text-ink-500">
                {readiness.ready ? "All required fields are approved and no blocking errors remain." : `${readiness.blockers.length} blocker(s) must be resolved by a human reviewer.`}
              </p>
            </div>
            <StatusBadge status={docStatus} />
          </div>
          <div className="mt-3">
            {readiness.requiredTotal > 0 ? (
              <ProgressBar label="Required fields approved" value={readiness.requiredApproved} max={readiness.requiredTotal} />
            ) : (
              <p className="text-[0.76rem] text-ink-500">
                No required fields for this category. Approval uses the document-level review and validation checks above.
              </p>
            )}
          </div>
          {readiness.blockers.length ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-[0.76rem] font-medium text-warn">Show blockers ({readiness.blockers.length})</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[0.74rem] text-ink-600">
                {readiness.blockers.slice(0, 12).map((b, i) => <li key={i}>{b}</li>)}
              </ul>
            </details>
          ) : null}
          {readiness.warnings.length ? (
            <details className="mt-1">
              <summary className="cursor-pointer text-[0.76rem] font-medium text-ink-600">Warnings ({readiness.warnings.length})</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[0.74rem] text-ink-600">
                {readiness.warnings.slice(0, 8).map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </details>
          ) : null}
        </section>

        <section className="card overflow-hidden" aria-label="Extracted fields">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-3 py-2">
            <h2 className="section-title">Extracted fields</h2>
            <button type="button" className="btn btn-sm xl:hidden" onClick={() => setFilterOpen((v) => !v)} aria-expanded={filterOpen}>Filters</button>
          </div>
          <div className={`${filterOpen ? "block" : "hidden"} border-b border-ink-100 p-3 xl:block`}>
            <div className="flex flex-wrap gap-1">
              {([
                ["all", `All ${fields.length}`],
                ["review", "Needs review"],
                ["issues", "Evidence / issues"],
                ["approved", "Approved"],
              ] as [Filter, string][]).map(([key, label]) => (
                <button key={key} type="button" className={`btn btn-sm ${filter === key ? "btn-primary" : ""}`} onClick={() => setFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
            <input className="input mt-2" placeholder="Filter fields by name or value" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter fields" />
          </div>

          <div className="max-h-[46vh] overflow-y-auto">
            {filtered.length === 0 ? (
              <p className="p-6 text-center text-[0.82rem] text-ink-500">No fields match this filter.</p>
            ) : (
              <ul className="divide-y divide-ink-100">
                {filtered.map((field) => {
                  const isSelected = field.id === selectedId;
                  return (
                    <li key={field.id}>
                      <button
                        type="button"
                        onClick={() => selectField(field)}
                        className={`flex w-full items-start justify-between gap-3 px-3 py-2 text-left focus-ring ${isSelected ? "bg-accent-soft/50" : "hover:bg-ink-50"}`}
                        aria-expanded={isSelected}
                      >
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-[0.8rem] font-medium">{field.label}</span>
                            {field.isRequired ? <span className="chip chip-neutral">required</span> : null}
                            {field.corrected ? <span className="chip chip-blue">human-corrected</span> : null}
                          </span>
                          <span className="mt-0.5 block truncate text-[0.78rem] text-ink-700">{field.valueText}</span>
                          {field.issues.length ? (
                            <span className="mt-0.5 block truncate text-[0.7rem] text-danger">{field.issues[0].message}</span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <StatusBadge status={field.status} />
                          {field.confidence !== null ? <span className="text-[0.66rem] text-ink-400">confidence {formatPercent(field.confidence, 0)}</span> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        {selected ? (
          <section className="card p-4" aria-label="Field inspector">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-[0.66rem] font-semibold uppercase tracking-wider text-ink-400">{selected.path}</p>
                <h2 className="section-title">{selected.label}</h2>
              </div>
              <div className="flex flex-wrap gap-1">
                <StatusBadge status={selected.status} />
                <StatusBadge status={selected.evidenceStatus} />
                <StatusBadge status={selected.validationStatus} />
              </div>
            </div>

            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="rounded-md border border-ink-200 p-2.5">
                <p className="text-[0.66rem] uppercase tracking-wider text-ink-400">Current value</p>
                <p className="mt-0.5 break-words text-[0.9rem] font-medium">{selected.valueText}</p>
                {selected.corrected ? (
                  <p className="mt-1 text-[0.7rem] text-ink-500">
                    Original extraction: <span className="line-through">{selected.originalText || "—"}</span>
                    {selected.correctedBy ? ` · by ${selected.correctedBy}` : ""}
                  </p>
                ) : null}
              </div>
              <div className="rounded-md border border-ink-200 p-2.5">
                <p className="text-[0.66rem] uppercase tracking-wider text-ink-400">Source evidence</p>
                {selected.evidence.length ? (
                  <>
                    <p className="mt-0.5 text-[0.78rem]">
                      Page {selected.evidence[0].pageNo ?? "?"} · {selected.evidence[0].sourceKind === "ocr" ? "OCR text" : "digital text"} · {selected.evidence[0].verified ? "verified in text layer" : "unverified"}
                    </p>
                    <p className="mono mt-1 break-words rounded bg-ink-50 p-1.5 text-ink-700">{selected.evidence[0].snippet}</p>
                    {selected.evidence[0].pageNo ? (
                      <button type="button" className="btn btn-sm mt-1" onClick={() => setPageNo(selected.evidence[0].pageNo!)}>Show on page</button>
                    ) : null}
                  </>
                ) : (
                  <p className="mt-1 text-[0.78rem] text-danger">No evidence reference is attached. This value cannot be approved without correction.</p>
                )}
              </div>
            </div>

            {selected.issues.length ? (
              <ul className="mt-3 space-y-1">
                {selected.issues.map((issue, i) => (
                  <li key={i} className="rounded-md border border-[#efc6c1] bg-danger-soft px-2.5 py-1.5 text-[0.74rem] text-danger">
                    <span className="mono mr-1">{issue.rule}</span>{issue.message}
                  </li>
                ))}
              </ul>
            ) : null}

            {selected.correctionReason ? (
              <p className="mt-2 text-[0.74rem] text-ink-600"><span className="font-semibold">Correction reason:</span> {selected.correctionReason}</p>
            ) : null}

            {canReview && docStatus !== "approved" ? (
              <div className="mt-3 border-t border-ink-100 pt-3">
                {error ? <p role="alert" className="mb-2 rounded bg-danger-soft px-2 py-1 text-[0.76rem] text-danger">{error}</p> : null}
                {action === null ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn btn-accent"
                      onClick={() => {
                        if (selected.evidenceStatus === "weak" && !selected.corrected) {
                          setReason("");
                          setAction("approve");
                        } else {
                          void submitFieldAction("approve");
                        }
                      }}
                      disabled={busy}
                    >
                      {busy ? "Saving…" : "Approve field"}
                    </button>
                    <button type="button" className="btn" onClick={() => { setAction("correct"); setCorrection(selected.valueText === "—" ? "" : selected.valueText); }}>Correct value</button>
                    <button type="button" className="btn btn-danger" onClick={() => setAction("reject")}>Reject field</button>
                  </div>
                ) : action === "correct" ? (
                  <div className="space-y-2">
                    <label className="block">
                      <span className="label">Corrected value</span>
                      <input className="input" value={correction} onChange={(e) => setCorrection(e.target.value)} />
                    </label>
                    <label className="block">
                      <span className="label">Reason (required)</span>
                      <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. OCR misread 9 as 6; verified against page" />
                    </label>
                    <div className="flex gap-2">
                      <button type="button" className="btn btn-primary" disabled={busy || reason.trim().length < 3 || !correction.trim()} onClick={() => submitFieldAction("correct")}>
                        {busy ? "Saving…" : "Save correction"}
                      </button>
                      <button type="button" className="btn" onClick={() => setAction(null)}>Cancel</button>
                    </div>
                    <p className="text-[0.7rem] text-ink-500">The original extraction is preserved; this correction is stored as a separate review decision.</p>
                  </div>
                ) : action === "approve" ? (
                  <div className="space-y-2">
                    <label className="block">
                      <span className="label">Acknowledgement note (required for weak evidence)</span>
                      <input
                        className="input"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="e.g. Verified against the page; DA is the Algerian dinar (DZD)"
                      />
                    </label>
                    <div className="flex gap-2">
                      <button type="button" className="btn btn-accent" disabled={busy || reason.trim().length < 3} onClick={() => submitFieldAction("approve")}>
                        {busy ? "Saving…" : "Confirm approval"}
                      </button>
                      <button type="button" className="btn" onClick={() => setAction(null)}>Cancel</button>
                    </div>
                    <p className="text-[0.7rem] text-ink-500">The note is recorded on the review decision and in the audit trail.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="block">
                      <span className="label">Rejection reason (optional)</span>
                      <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
                    </label>
                    <div className="flex gap-2">
                      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => submitFieldAction("reject")}>Confirm rejection</button>
                      <button type="button" className="btn" onClick={() => setAction(null)}>Cancel</button>
                    </div>
                  </div>
                )}
                {selected.evidenceStatus === "weak" && action === null ? (
                  <p className="mt-2 text-[0.7rem] text-warn">Weak evidence: approving requires an acknowledgement note. Use “Correct value” if the OCR value is wrong.</p>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
