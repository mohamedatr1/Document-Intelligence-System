import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/auth/page-auth";
import { roleAtLeast } from "@/lib/auth/session";
import { all, one } from "@/lib/db/client";
import { safeJsonParse } from "@/lib/util";
import { Card, PageHeader, Stat, formatDateTime, formatPercent } from "@/components/ui";
import { StatusBadge, humanize } from "@/components/status-badge";

export const dynamic = "force-dynamic";

type Metrics = {
  cases?: number; casesPassed?: number; casesFailed?: number; casesErrored?: number;
  classificationAccuracy?: number | null; classificationCases?: number; abstentionCorrect?: boolean | null;
  fieldExactAccuracy?: number | null; fieldNormalizedAccuracy?: number | null; precision?: number | null; recall?: number | null;
  evidenceSupportRate?: number | null; unsupportedExtractionRate?: number | null; schemaValidationFailureRate?: number | null;
  expectedRuleDetectionRate?: number | null; processingFailureRate?: number | null; medianLatencyMs?: number | null; p95LatencyMs?: number | null;
  totalCostUsd?: number;
  byDocType?: Record<string, { cases: number; fieldNormalizedAccuracy: number | null; evidenceSupportRate: number | null; classificationAccuracy: number | null }>;
  byDataType?: Record<string, { fields: number; correct: number; accuracy: number | null }>;
};

export default async function EvaluationDetailPage(props: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await props.params;
  const run = await one<{
    id: string; org_id: string; dataset_key: string; dataset_hash: string; provider: string; model: string; extractor_version: string;
    status: string; cases_total: number; cases_completed: number; metrics_json: string | null; config_json: string | null;
    notes: string | null; started_at: string; finished_at: string | null; error: string | null; org_slug: string;
  }>(
    `SELECT r.id, r.org_id, r.dataset_key, r.dataset_hash, r.provider, r.model, r.extractor_version,
            r.status, r.cases_total, r.cases_completed, r.metrics_json, r.config_json, r.notes,
            r.started_at, r.finished_at, r.error, o.slug AS org_slug
     FROM evaluation_runs r JOIN orgs o ON o.id = r.org_id
     WHERE r.id = ?`,
    id,
  );
  if (!run) notFound();
  const runOrgId = run.org_id;
  const isSystemBenchmark = run.org_slug === "eval-lab" && roleAtLeast(user.role, "admin");
  if (runOrgId !== user.orgId && !isSystemBenchmark) notFound();
  const metrics = safeJsonParse<Metrics>(run.metrics_json, {});
  const config = safeJsonParse<Record<string, unknown>>(run.config_json, {});
  const cases = await all<{
    id: string; case_key: string; document_type: string; expected_json: string; actual_json: string | null;
    metrics_json: string | null; status: string; error: string | null; latency_ms: number | null; evidence_support_rate: number | null;
  }>("SELECT id, case_key, document_type, expected_json, actual_json, metrics_json, status, error, latency_ms, evidence_support_rate FROM evaluation_cases WHERE eval_run_id = ? ORDER BY created_at", id);

  return (
    <>
      <div className="mb-3 text-[0.75rem] text-ink-500"><Link href="/evaluation" className="hover:underline">Evaluation</Link> / {run.id}</div>
      <PageHeader
        eyebrow={`${run.provider} · ${run.model}`}
        title="Benchmark results"
        description={`Executed ${formatDateTime(run.started_at)} against dataset ${run.dataset_key} (hash ${run.dataset_hash.slice(0, 12)}…). ${run.notes ?? ""}`}
        actions={<div className="flex flex-col items-end gap-1"><StatusBadge status={run.status} /><Link className="text-[0.74rem] font-semibold text-accent hover:underline" href={`/api/evaluation/${run.id}/report`}>Download JSON report</Link></div>}
      />

      {run.status === "failed" || run.error ? (
        <div className="mb-4 rounded-lg border border-[#efc6c1] bg-danger-soft p-3 text-[0.8rem] text-danger">{run.error ?? "Run failed"}</div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Stat label="Field accuracy" value={formatPercent(metrics.fieldNormalizedAccuracy)} hint="Normalised" />
        <Stat label="Exact accuracy" value={formatPercent(metrics.fieldExactAccuracy)} hint="Strict equality" />
        <Stat label="Precision" value={formatPercent(metrics.precision)} hint={`${metrics.casesErrored ?? 0} errored cases`} />
        <Stat label="Recall" value={formatPercent(metrics.recall)} hint="Against authored truth" />
        <Stat label="Evidence support" value={formatPercent(metrics.evidenceSupportRate)} hint="Verified quotes" tone="good" />
        <Stat label="Unsupported rate" value={formatPercent(metrics.unsupportedExtractionRate)} hint="Should be near zero" tone={(metrics.unsupportedExtractionRate ?? 0) > 0.01 ? "danger" : "default"} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card>
          <h2 className="section-title mb-2">Quality</h2>
          <dl className="space-y-1.5 text-[0.78rem]">
            <div className="flex justify-between"><dt className="text-ink-500">Classification accuracy</dt><dd>{formatPercent(metrics.classificationAccuracy)} <span className="text-ink-400">({metrics.classificationCases ?? 0} cases)</span></dd></div>
            <div className="flex justify-between"><dt className="text-ink-500">Abstention on unknown</dt><dd>{metrics.abstentionCorrect === null || metrics.abstentionCorrect === undefined ? "—" : metrics.abstentionCorrect ? "correct" : "failed"}</dd></div>
            <div className="flex justify-between"><dt className="text-ink-500">Schema failure rate</dt><dd>{formatPercent(metrics.schemaValidationFailureRate)}</dd></div>
            <div className="flex justify-between"><dt className="text-ink-500">Business rule detection</dt><dd>{formatPercent(metrics.expectedRuleDetectionRate)}</dd></div>
            <div className="flex justify-between"><dt className="text-ink-500">Processing failures</dt><dd>{formatPercent(metrics.processingFailureRate)}</dd></div>
            <div className="flex justify-between"><dt className="text-ink-500">Total model cost</dt><dd>{metrics.totalCostUsd ? `$${metrics.totalCostUsd.toFixed(4)}` : "$0.00 (no priced provider)"}</dd></div>
          </dl>
        </Card>
        <Card>
          <h2 className="section-title mb-2">By document type</h2>
          <table className="table">
            <thead><tr><th>Type</th><th>Cases</th><th>Field acc.</th><th>Evidence</th></tr></thead>
            <tbody>
              {Object.entries(metrics.byDocType ?? {}).map(([type, v]) => (
                <tr key={type}><td className="capitalize">{type.replace(/_/g, " ")}</td><td className="tabular">{v.cases}</td><td className="tabular">{formatPercent(v.fieldNormalizedAccuracy)}</td><td className="tabular">{formatPercent(v.evidenceSupportRate)}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card>
          <h2 className="section-title mb-2">By data type</h2>
          <table className="table">
            <thead><tr><th>Type</th><th>Fields</th><th>Correct</th><th>Accuracy</th></tr></thead>
            <tbody>
              {Object.entries(metrics.byDataType ?? {}).map(([type, v]) => (
                <tr key={type}><td className="capitalize">{type}</td><td className="tabular">{v.fields}</td><td className="tabular">{v.correct}</td><td className="tabular">{formatPercent(v.accuracy)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 border-t border-ink-100 pt-2 text-[0.74rem] text-ink-500">
            <p>Median latency: {metrics.medianLatencyMs ? `${(metrics.medianLatencyMs / 1000).toFixed(2)}s` : "—"}</p>
            <p>p95 latency: {metrics.p95LatencyMs ? `${(metrics.p95LatencyMs / 1000).toFixed(2)}s` : "—"}</p>
            <p>Extractor: {run.extractor_version} · OCR languages: {String((config as { ocrLanguages?: string }).ocrLanguages ?? "eng+fra+ara")}</p>
          </div>
        </Card>
      </div>

      <Card padded={false} className="mt-4">
        <div className="flex items-center justify-between px-5 py-3">
          <h2 className="section-title">Cases</h2>
          <p className="text-[0.72rem] text-ink-500">{metrics.casesPassed ?? 0} fully correct · {metrics.casesFailed ?? 0} with mismatches · {metrics.casesErrored ?? 0} errored</p>
        </div>
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Case</th><th>Type</th><th>Category</th><th>Field acc.</th><th>Evidence</th><th>Rules</th><th>Latency</th><th>Status</th></tr></thead>
            <tbody>
              {cases.map((c) => {
                const actual = safeJsonParse<{
                  category?: string | null;
                  metrics?: { fieldNormalizedAccuracy?: number; precision?: number; recall?: number };
                  rules?: { expectedRule?: string | null; expectedRuleCaught?: boolean; injectionFlagged?: boolean };
                  comparisons?: { path: string; expected: unknown; actual: unknown; normalized: boolean }[];
                }>(c.actual_json, {});
                const bad = (actual.comparisons ?? []).filter((m) => !m.normalized);
                return (
                  <tr key={c.id}>
                    <td>
                      <p className="font-medium">{c.case_key}</p>
                      {bad.length ? (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-[0.7rem] text-danger">{bad.length} mismatched field(s)</summary>
                          <ul className="mt-1 space-y-0.5 text-[0.68rem] text-ink-600">
                            {bad.slice(0, 8).map((m) => <li key={m.path}><span className="mono">{m.path}</span>: expected <span className="font-medium">{JSON.stringify(m.expected)}</span>, got <span className="font-medium">{JSON.stringify(m.actual)}</span></li>)}
                          </ul>
                        </details>
                      ) : null}
                    </td>
                    <td className="capitalize">{c.document_type.replace(/_/g, " ")}</td>
                    <td>{actual.category ?? "—"}<span className="block text-[0.66rem] text-ink-400">expected {safeJsonParse<{ category?: string }>(c.expected_json, {}).category}</span></td>
                    <td className="tabular">{formatPercent(actual.metrics?.fieldNormalizedAccuracy)}</td>
                    <td className="tabular">{formatPercent(c.evidence_support_rate)}</td>
                    <td className="text-[0.7rem]">
                      {actual.rules?.expectedRule ? <span className={actual.rules.expectedRuleCaught ? "text-accent" : "text-danger"}>{actual.rules.expectedRule} {actual.rules.expectedRuleCaught ? "caught" : "missed"}</span> : <span className="text-ink-400">—</span>}
                      {actual.rules?.injectionFlagged ? <span className="chip chip-amber ml-1">injection flagged</span> : null}
                    </td>
                    <td className="tabular">{c.latency_ms !== null ? `${(c.latency_ms / 1000).toFixed(2)}s` : "—"}</td>
                    <td><StatusBadge status={c.status} />{c.error ? <p className="mt-1 max-w-[220px] text-[0.68rem] text-danger">{c.error}</p> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-4 rounded-lg border border-ink-200 bg-white/60 p-4 text-[0.76rem] leading-relaxed text-ink-600">
        <p className="font-semibold">Interpretation guardrails</p>
        <p className="mt-1">
          These numbers describe this dataset and this extractor version only. The dataset is synthetic and authored with the cases; degraded scans intentionally exercise OCR failure modes. Field accuracy counts the ambiguous-date case as correct only when the system abstains from asserting a date. Evidence support is computed from our own text layer, not from provider claims. Do not generalise these figures to production traffic without a representative, consented evaluation set.
        </p>
        <p className="mt-1 text-ink-500">Provider status at run time: {run.provider === "heuristic" ? "offline deterministic rules (no external calls)" : "live model provider"}. No mocked responses are included.</p>
      </div>
    </>
  );
}
