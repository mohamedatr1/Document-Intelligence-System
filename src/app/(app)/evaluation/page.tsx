import fs from "node:fs";
import path from "node:path";
import Link from "next/link";
import { requirePageUser } from "@/lib/auth/page-auth";
import { roleAtLeast } from "@/lib/auth/session";
import { config, providerStatus } from "@/lib/config";
import { all } from "@/lib/db/client";
import { safeJsonParse } from "@/lib/util";
import { Card, EmptyState, PageHeader, Stat, formatDateTime, formatPercent } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { RunEvaluationButton } from "@/components/run-evaluation-button";

export const dynamic = "force-dynamic";

type Manifest = { key: string; datasetHash: string; cases: { key: string; docType: string; tags: string[]; sha256: string }[] };

export default async function EvaluationPage() {
  const user = await requirePageUser();
  const provider = providerStatus();
  const manifestPath = path.join(config.benchmarkDir, "manifest.json");
  const manifest = fs.existsSync(manifestPath) ? safeJsonParse<Manifest | null>(fs.readFileSync(manifestPath, "utf8"), null) : null;

  const runs = roleAtLeast(user.role, "admin")
    ? await all<{
      id: string; dataset_key: string; dataset_hash: string; provider: string; model: string; status: string;
      cases_total: number; cases_completed: number; metrics_json: string | null; started_at: string; finished_at: string | null; error: string | null;
    }>("SELECT id, dataset_key, dataset_hash, provider, model, status, cases_total, cases_completed, metrics_json, started_at, finished_at, error FROM evaluation_runs WHERE org_id = (SELECT id FROM orgs WHERE slug = 'eval-lab') OR org_id = ? ORDER BY started_at DESC LIMIT 20", user.orgId)
    : await all<{
      id: string; dataset_key: string; dataset_hash: string; provider: string; model: string; status: string;
      cases_total: number; cases_completed: number; metrics_json: string | null; started_at: string; finished_at: string | null; error: string | null;
    }>("SELECT id, dataset_key, dataset_hash, provider, model, status, cases_total, cases_completed, metrics_json, started_at, finished_at, error FROM evaluation_runs WHERE org_id = ? ORDER BY started_at DESC LIMIT 20", user.orgId);

  const latest = runs[0];
  const latestMetrics = latest?.metrics_json ? safeJsonParse<Record<string, number | null>>(latest.metrics_json, {}) : null;
  const tagCounts = manifest?.cases.reduce<Record<string, number>>((acc, c) => { for (const t of c.tags) acc[t] = (acc[t] ?? 0) + 1; return acc; }, {}) ?? {};
  const typeCounts = manifest?.cases.reduce<Record<string, number>>((acc, c) => { acc[c.docType] = (acc[c.docType] ?? 0) + 1; return acc; }, {}) ?? {};

  return (
    <>
      <PageHeader
        eyebrow="Measurement"
        title="Evaluation & benchmark"
        description="Extraction quality is measured against an authored ground-truth dataset that is generated locally and executed through the real pipeline. Results are stored, reproducible and never hand-written."
        actions={
          <RunEvaluationButton
            opencodeGoConfigured={Boolean(provider.configuredLiveProviders.includes("opencode-go"))}
            opencodeGoModel={provider.liveModel}
            openaiConfigured={Boolean(provider.configuredLiveProviders.includes("openai"))}
          />
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Stat label="Field accuracy" value={latestMetrics ? formatPercent(latestMetrics.fieldNormalizedAccuracy as number) : "—"} hint="Normalised, per field" />
        <Stat label="Precision" value={latestMetrics ? formatPercent(latestMetrics.precision as number) : "—"} hint="Correct / extracted" />
        <Stat label="Recall" value={latestMetrics ? formatPercent(latestMetrics.recall as number) : "—"} hint="Correct / expected" />
        <Stat label="Evidence support" value={latestMetrics ? formatPercent(latestMetrics.evidenceSupportRate as number) : "—"} hint="Verified source quotes" />
        <Stat label="Classification" value={latestMetrics ? formatPercent(latestMetrics.classificationAccuracy as number) : "—"} hint="Exact category" />
        <Stat label="p95 latency" value={latestMetrics?.p95LatencyMs ? `${(Number(latestMetrics.p95LatencyMs) / 1000).toFixed(1)}s` : "—"} hint="Per document" />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Card padded={false}>
          <div className="flex items-center justify-between px-5 py-3">
            <h2 className="section-title">Evaluation runs</h2>
            <span className="text-[0.72rem] text-ink-500">{runs.length} recorded</span>
          </div>
          {runs.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No evaluation has been executed"
                description="Run the benchmark to execute the real pipeline over the synthetic dataset and store measured results."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th>Run</th><th>Provider</th><th>Cases</th><th>Field acc.</th><th>Evidence</th><th>Status</th><th>Started</th></tr></thead>
                <tbody>
                  {runs.map((r) => {
                    const m = r.metrics_json ? safeJsonParse<Record<string, number | null>>(r.metrics_json, {}) : null;
                    return (
                      <tr key={r.id}>
                        <td><Link className="font-medium hover:underline" href={`/evaluation/${r.id}`}>{r.id.slice(0, 18)}…</Link><p className="mono text-[0.66rem] text-ink-400">{r.dataset_key}</p></td>
                        <td>{r.provider}<p className="text-[0.68rem] text-ink-400">{r.model}</p></td>
                        <td className="tabular">{r.cases_completed}/{r.cases_total}</td>
                        <td className="tabular font-medium">{m ? formatPercent(m.fieldNormalizedAccuracy as number) : "—"}</td>
                        <td className="tabular">{m ? formatPercent(m.evidenceSupportRate as number) : "—"}</td>
                        <td><StatusBadge status={r.status} /></td>
                        <td className="whitespace-nowrap text-ink-500">{formatDateTime(r.started_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="section-title mb-2">Dataset</h2>
            {manifest ? (
              <>
                <p className="text-[0.8rem] text-ink-600">{manifest.cases.length} synthetic documents · hash <span className="mono">{manifest.datasetHash.slice(0, 12)}…</span></p>
                <p className="mt-1 text-[0.74rem] text-ink-500">{Object.entries(typeCounts).map(([k, v]) => `${k} (${v})`).join(" · ")}</p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).map(([t, n]) => <span key={t} className="chip chip-neutral">{t} {n}</span>)}
                </div>
                <p className="mt-2 text-[0.72rem] leading-relaxed text-ink-500">
                  Cases cover clean digital PDFs, image-only scans, degraded scans, multi-page tables, missing values, inconsistent totals, ambiguous dates, duplicate invoices, German labels, an unknown memo and prompt-injection content.
                </p>
              </>
            ) : <p className="text-[0.8rem] text-ink-500">Dataset has not been generated. Run the benchmark to create it.</p>}
          </Card>

          <Card>
            <h2 className="section-title mb-2">Method & honesty notes</h2>
            <ul className="space-y-1.5 text-[0.76rem] leading-relaxed text-ink-600">
              <li>• Ground truth is authored with each synthetic case; it is not produced from model output.</li>
              <li>• Normalised accuracy tolerates numeric rounding (0.005) and case/whitespace differences; exact accuracy is strict.</li>
              <li>• Precision counts extra extracted values as false positives; recall counts missing or wrong expected values.</li>
              <li>• Evidence support rate is the share of extracted fields whose quote was found in our own text layer.</li>
              <li>• The deterministic rule engine is the default provider. A live model is only used when an API key is configured; mock responses are never counted as evaluation.</li>
              <li>• Cost is reported only when the provider returns token counts and prices are configured; otherwise it is 0.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
