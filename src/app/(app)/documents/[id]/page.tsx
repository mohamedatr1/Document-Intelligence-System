import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/auth/page-auth";
import { roleAtLeast } from "@/lib/auth/session";
import { getDocumentDetail, listDocJobs, listJobAttemptsForJobs } from "@/lib/documents/queries";
import { approvalReadiness } from "@/lib/documents/review-service";
import { one } from "@/lib/db/client";
import { Card, PageHeader, formatBytes, formatDateTime, formatPercent } from "@/components/ui";
import { StatusBadge, humanize } from "@/components/status-badge";
import { ReviewWorkspace } from "@/components/review-workspace";
import type { TablePreview } from "@/lib/documents/table";
import { DocumentActions } from "@/components/document-actions";
import { AutoRefresh } from "@/components/auto-refresh";
import { safeJsonParse } from "@/lib/util";

export const dynamic = "force-dynamic";

const TABS = [
  ["review", "Review"],
  ["validation", "Validation"],
  ["history", "Processing history"],
  ["audit", "Audit trail"],
] as const;

export default async function DocumentPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageUser();
  const { id } = await props.params;
  const sp = await props.searchParams;
  const tab = typeof sp.tab === "string" && TABS.some(([k]) => k === sp.tab) ? sp.tab : "review";
  const fieldParam = typeof sp.field === "string" ? sp.field : undefined;

  const detail = await getDocumentDetail(user.orgId, id);
  if (!detail) notFound();

  const { doc, currentVersion, run, pages, fields, validations, decisions, approvals, audit, versions, runs } = detail;
  const readiness = await approvalReadiness(user.orgId, doc.id);
  const jobs = await listDocJobs(user.orgId, doc.id);
  const activeRun = runs.find((r) => r.status === "queued" || r.status === "running");
  const canReview = roleAtLeast(user.role, "reviewer");
  const canAdmin = roleAtLeast(user.role, "admin");

  const uploader = await one<{ name: string }>("SELECT name FROM users WHERE id = ?", doc.created_by);
  const approver = doc.approved_by ? await one<{ name: string }>("SELECT name FROM users WHERE id = ?", doc.approved_by) : undefined;
  const classification = run?.classification_json ? safeJsonParse<{ confidence?: number; abstained?: boolean; requestedCategory?: string | null; candidates?: { category: string; score: number; evidence: string[] }[] }>(run.classification_json, {}) : null;
  const manualCategory = Boolean(classification?.requestedCategory && classification.requestedCategory === doc.category);
  const latestApproval = approvals.find((a) => !a.revoked_at);
  const failedValidations = validations.filter((v) => !v.passed);
  const passedValidations = validations.filter((v) => v.passed);
  const jobAttempts = tab === "history"
    ? await listJobAttemptsForJobs(jobs.filter((j) => ["failed", "dead", "done"].includes(j.status)).map((j) => j.id))
    : new Map<string, { attempt_no: number; status: string; error: string | null; started_at: string; finished_at: string | null; duration_ms: number | null; worker_id: string }[]>();

  return (
    <>
      <AutoRefresh active={doc.status === "processing" || doc.status === "uploaded"} />
      <div className="mb-3 flex items-center gap-2 text-[0.75rem] text-ink-500">
        <Link href="/documents" className="hover:underline">Documents</Link>
        <span>/</span>
        <span className="truncate">{doc.title}</span>
      </div>

      <PageHeader
        eyebrow={`${doc.category ?? "unclassified"} · version ${currentVersion?.version_no ?? 1}`}
        title={doc.title}
        description={doc.notes ?? undefined}
        actions={
          <div className="flex flex-col items-end gap-1">
            <StatusBadge status={doc.status} />
            <span className="text-[0.7rem] text-ink-500">Updated {formatDateTime(doc.updated_at)}</span>
          </div>
        }
      />

      <div className="mb-5 grid gap-3 md:grid-cols-4">
        <div className="card p-3">
          <p className="text-[0.66rem] uppercase tracking-wider text-ink-400">Classification</p>
          <p className="mt-1 text-[0.9rem] font-medium capitalize">{doc.category ?? "unknown"}</p>
          <p className="text-[0.72rem] text-ink-500">{manualCategory ? "manually assigned on reprocess" : doc.category_confidence !== null ? `confidence ${formatPercent(doc.category_confidence, 0)}` : "classifier abstained"}</p>
        </div>
        <div className="card p-3">
          <p className="text-[0.66rem] uppercase tracking-wider text-ink-400">Version</p>
          <p className="mt-1 text-[0.9rem] font-medium">v{currentVersion?.version_no ?? 1} · {currentVersion?.page_count ?? "?"} pages</p>
          <p className="mono truncate text-[0.68rem] text-ink-500" title={currentVersion?.sha256}>sha256 {currentVersion?.sha256?.slice(0, 16)}…</p>
        </div>
        <div className="card p-3">
          <p className="text-[0.66rem] uppercase tracking-wider text-ink-400">Text source</p>
          <p className="mt-1 text-[0.9rem] font-medium">{currentVersion?.text_source ?? "—"}</p>
          <p className="text-[0.72rem] text-ink-500">{pages.filter((p) => p.text_source === "ocr").length} OCR page(s)</p>
        </div>
        <div className="card p-3">
          <p className="text-[0.66rem] uppercase tracking-wider text-ink-400">Uploaded by</p>
          <p className="mt-1 text-[0.9rem] font-medium">{uploader?.name ?? "—"}</p>
          <p className="text-[0.72rem] text-ink-500">{formatDateTime(doc.created_at)} · {formatBytes(currentVersion?.size)}</p>
        </div>
      </div>

      {doc.status === "approved" && latestApproval ? (
        <div className="mb-4 rounded-lg border border-[#bfdccf] bg-accent-soft p-3 text-[0.8rem] text-[#14513f]">
          Approved {formatDateTime(latestApproval.approved_at)}{approver?.name ? ` by ${approver.name}` : ""}. Snapshot <span className="mono">{latestApproval.snapshot_hash.slice(0, 16)}…</span>
          {latestApproval.note ? ` · ${latestApproval.note}` : ""}
        </div>
      ) : null}

      <div className="mb-4">
        <DocumentActions
          docId={doc.id}
          docStatus={doc.status}
          ready={readiness.ready}
          canReview={canReview}
          canAdmin={canAdmin}
          activeRunId={activeRun?.id ?? null}
          approved={doc.status === "approved"}
        />
      </div>

      <nav className="mb-4 flex gap-1 overflow-x-auto border-b border-ink-200" aria-label="Document sections">
        {TABS.map(([key, label]) => (
          <Link
            key={key}
            href={`/documents/${doc.id}?tab=${key}`}
            aria-current={tab === key ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-[0.82rem] font-medium ${tab === key ? "border-ink-900 text-ink-900" : "border-transparent text-ink-500 hover:text-ink-800"}`}
          >
            {label}
            {key === "validation" && failedValidations.length ? <span className="ml-1.5 rounded-full bg-danger-soft px-1.5 text-[0.66rem] text-danger">{failedValidations.length}</span> : null}
          </Link>
        ))}
      </nav>

      {tab === "review" ? (
        <ReviewWorkspace
          docId={doc.id}
          versionId={currentVersion?.id ?? ""}
          pages={pages.map((p) => ({ pageNo: p.page_no, width: p.width, height: p.height, textSource: p.text_source, ocrConfidence: p.ocr_confidence, text: p.text, hasImage: Boolean(p.image_blob_id), table: p.table_json ? safeJsonParse<TablePreview | null>(p.table_json, null) : null }))}
          fields={fields.map((f) => ({
            id: f.id,
            path: f.field_path,
            label: f.label,
            groupKey: f.group_key,
            dataType: f.data_type,
            valueText: f.currentText,
            originalText: f.normalized_text ?? f.value_text ?? "—",
            corrected: f.corrected,
            confidence: f.confidence,
            method: f.method,
            evidenceStatus: f.evidence_status,
            validationStatus: f.validation_status,
            status: f.status,
            isRequired: Boolean(f.is_required),
            evidence: f.evidence.map((e) => ({ pageNo: e.page_no, snippet: e.snippet, bbox: e.bbox_json ? safeJsonParse(e.bbox_json, null) : null, verified: Boolean(e.verified), sourceKind: e.source_kind })),
            issues: f.validations.map((v) => ({ rule: v.rule_code, message: v.message, severity: v.severity })),
            correctionReason: f.correctionReason,
            correctedBy: f.correctedBy,
          }))}
          canReview={canReview}
          docStatus={doc.status}
          readiness={{ ready: readiness.ready, blockers: readiness.blockers, warnings: readiness.warnings, requiredTotal: readiness.requiredTotal, requiredApproved: readiness.requiredApproved }}
        />
      ) : null}

      {tab === "validation" ? (
        <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
          <Card padded={false}>
            <div className="flex items-center justify-between px-5 py-3">
              <h2 className="section-title">Validation results</h2>
              <span className="text-[0.74rem] text-ink-500">{failedValidations.length} open · {passedValidations.length} passed</span>
            </div>
            {validations.length === 0 ? (
              <p className="px-5 pb-5 text-[0.82rem] text-ink-500">No validation results recorded for the latest run.</p>
            ) : (
              <ul className="divide-y divide-ink-100">
                {[...failedValidations, ...passedValidations].map((v) => (
                  <li key={v.id} className="px-5 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={v.severity} />
                      <span className="mono text-[0.72rem] text-ink-500">{v.rule_code}</span>
                      {v.passed ? <span className="chip chip-green">passed</span> : <span className="chip chip-red">open</span>}
                      {v.field_path ? <span className="mono text-[0.7rem] text-ink-400">{v.field_path}</span> : null}
                    </div>
                    <p className={`mt-1 text-[0.8rem] ${v.passed ? "text-ink-500" : "text-ink-800"}`}>{v.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <div className="space-y-4">
            <Card>
              <h2 className="section-title mb-2">How validation works</h2>
              <p className="text-[0.8rem] leading-relaxed text-ink-600">
                Structural validation checks that each value matches its declared type and schema. Business rules run independently of the extractor: totals are reconciled, dates ordered, duplicates detected and evidence verified against the text layer. A structurally valid model response is never treated as a correct extraction.
              </p>
              <p className="mt-2 text-[0.76rem] leading-relaxed text-ink-500">
                Rules re-run when a reviewer corrects a value. Corrections are stored as separate decisions; the original extraction remains visible.
              </p>
            </Card>
            <Card>
              <h2 className="section-title mb-2">Run details</h2>
              {run ? (
                <dl className="space-y-1.5 text-[0.78rem]">
                  <div className="flex justify-between gap-3"><dt className="text-ink-500">Provider</dt><dd>{run.provider}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-ink-500">Schema</dt><dd className="mono">{run.schema_key ?? "none"}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-ink-500">Status</dt><dd><StatusBadge status={run.status} /></dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-ink-500">Started</dt><dd>{formatDateTime(run.started_at)}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-ink-500">Finished</dt><dd>{formatDateTime(run.finished_at)}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-ink-500">Classifier</dt><dd>{classification?.confidence !== undefined ? `${formatPercent(classification.confidence, 0)}${classification.abstained ? " (abstained)" : ""}` : "—"}</dd></div>
                </dl>
              ) : <p className="text-[0.8rem] text-ink-500">No run recorded.</p>}
              {classification?.candidates?.length ? (
                <div className="mt-3 border-t border-ink-100 pt-2">
                  <p className="text-[0.68rem] font-semibold uppercase tracking-wider text-ink-400">Classification candidates</p>
                  <ul className="mt-1 space-y-0.5 text-[0.75rem]">
                    {classification.candidates.slice(0, 3).map((c) => <li key={c.category} className="flex justify-between"><span className="capitalize">{c.category}</span><span className="tabular text-ink-500">{formatPercent(c.score, 0)}</span></li>)}
                  </ul>
                </div>
              ) : null}
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "history" ? (
        <div className="space-y-4">
          <Card padded={false}>
            <h2 className="section-title px-5 py-3">Pipeline runs</h2>
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th>Run</th><th>Status</th><th>Provider</th><th>Schema</th><th>Started</th><th>Finished</th><th>Error</th></tr></thead>
                <tbody>
                  {runs.length === 0 ? <tr><td colSpan={7} className="p-5 text-center text-ink-500">No runs.</td></tr> : runs.map((r) => (
                    <tr key={r.id}>
                      <td className="mono text-[0.7rem]">{r.id}{r.attempt_of_run_id ? <span className="ml-1 chip chip-neutral">rerun</span> : null}</td>
                      <td><StatusBadge status={r.status} /></td>
                      <td>{r.provider}</td>
                      <td className="mono">{r.schema_key ?? "—"}</td>
                      <td>{formatDateTime(r.started_at)}</td>
                      <td>{formatDateTime(r.finished_at)}</td>
                      <td className="max-w-[240px] truncate text-danger" title={r.error ?? undefined}>{r.error ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card padded={false}>
            <h2 className="section-title px-5 py-3">Jobs & attempts</h2>
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th>Stage</th><th>Status</th><th>Attempts</th><th>Duration</th><th>Worker</th><th>Error</th></tr></thead>
                <tbody>
                  {jobs.length === 0 ? <tr><td colSpan={6} className="p-5 text-center text-ink-500">No jobs.</td></tr> : jobs.map((j) => (
                    <tr key={j.id}>
                      <td className="capitalize">{j.stage}</td>
                      <td><StatusBadge status={j.status} /></td>
                      <td className="tabular">{j.attempts}/{j.max_attempts}</td>
                      <td className="tabular">{j.duration_ms !== null ? `${(j.duration_ms / 1000).toFixed(2)}s` : "—"}</td>
                      <td className="mono max-w-[160px] truncate text-[0.68rem]" title={j.worker_id ?? undefined}>{j.worker_id ?? "—"}</td>
                      <td className="max-w-[280px]">
                        {j.last_error ? <span className="text-[0.74rem] text-danger">{j.last_error}</span> : <span className="text-ink-400">—</span>}
                        {jobAttempts.get(j.id)?.length ? (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-[0.7rem] text-ink-500">Attempt log</summary>
                            <ul className="mt-1 space-y-0.5 text-[0.68rem] text-ink-500">
                              {(jobAttempts.get(j.id) ?? []).map((a) => <li key={a.attempt_no}>#{a.attempt_no} {a.status} {a.error ? `· ${a.error}` : ""}</li>)}
                            </ul>
                          </details>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card padded={false}>
              <h2 className="section-title px-5 py-3">Versions</h2>
              <table className="table">
                <thead><tr><th>Version</th><th>Source</th><th>Pages</th><th>Uploaded</th></tr></thead>
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td>v{v.version_no} {v.id === doc.current_version_id ? <span className="chip chip-green">current</span> : null}</td>
                      <td>{v.source}</td>
                      <td>{v.page_count ?? "—"}</td>
                      <td>{formatDateTime(v.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card padded={false}>
              <h2 className="section-title px-5 py-3">Approvals</h2>
              <table className="table">
                <thead><tr><th>Time</th><th>Snapshot</th><th>Note</th></tr></thead>
                <tbody>
                  {approvals.length === 0 ? <tr><td colSpan={3} className="p-5 text-center text-ink-500">Not approved.</td></tr> : approvals.map((a) => (
                    <tr key={a.id}>
                      <td>{formatDateTime(a.approved_at)}</td>
                      <td className="mono text-[0.7rem]">{a.snapshot_hash.slice(0, 12)}…</td>
                      <td>{a.note ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "audit" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card padded={false}>
            <h2 className="section-title px-5 py-3">Review decisions</h2>
            {decisions.length === 0 ? <p className="px-5 pb-5 text-[0.82rem] text-ink-500">No human decisions recorded.</p> : (
              <ul className="divide-y divide-ink-100">
                {decisions.map((d) => (
                  <li key={d.id} className="px-5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[0.8rem] font-medium">{humanize(d.action)}</span>
                      <span className="text-[0.7rem] text-ink-400">{formatDateTime(d.created_at)} · {d.reviewer_name ?? "system"}</span>
                    </div>
                    {d.old_value || d.new_value ? (
                      <p className="mono mt-1 break-words text-[0.72rem] text-ink-600">
                        {d.old_value ?? "—"} → {d.new_value ?? "—"}
                      </p>
                    ) : null}
                    {d.reason ? <p className="mt-1 text-[0.76rem] text-ink-600">{d.reason}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card padded={false}>
            <h2 className="section-title px-5 py-3">Audit events</h2>
            {audit.length === 0 ? <p className="px-5 pb-5 text-[0.82rem] text-ink-500">No audit events.</p> : (
              <ul className="divide-y divide-ink-100">
                {audit.map((e) => (
                  <li key={e.id} className="px-5 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="mono text-[0.74rem]">{e.action}</span>
                      <span className="text-[0.68rem] text-ink-400">{formatDateTime(e.created_at)}</span>
                    </div>
                    <p className="text-[0.7rem] text-ink-500">{e.actor_type}{e.actor_id ? ` · ${e.actor_id}` : ""}</p>
                    {e.metadata_json ? (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-[0.68rem] text-ink-400">Metadata</summary>
                        <pre className="mt-1 overflow-x-auto rounded bg-ink-50 p-2 text-[0.66rem] text-ink-600">{JSON.stringify(safeJsonParse(e.metadata_json, {}), null, 2)}</pre>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}
