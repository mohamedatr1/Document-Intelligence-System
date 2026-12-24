import Link from "next/link";
import { requirePageUser } from "@/lib/auth/page-auth";
import { documentKpis, queueStats, providerFailureCount, recentStageDurations } from "@/lib/observability/metrics";
import { listDocuments, listWorkers, latestRun } from "@/lib/documents/queries";
import { providerStatus } from "@/lib/config";
import { all } from "@/lib/db/client";
import { roleAtLeast } from "@/lib/auth/session";
import { safeJsonParse } from "@/lib/util";
import { Card, EmptyState, PageHeader, Stat, formatDateTime, formatPercent } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { one } from "@/lib/db/client";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const user = await requirePageUser();
  const kpis = await documentKpis(user.orgId);
  const queue = await queueStats(user.orgId);
  const provider = providerStatus();
  const workers = roleAtLeast(user.role, "admin") ? await listWorkers(user.orgId) : [];
  const backlog = await listDocuments(user.orgId, { status: "needs_review", limit: 6 });
  const recent = await listDocuments(user.orgId, { limit: 8 });
  const stages = await recentStageDurations(user.orgId);
  const providerFailures = await providerFailureCount(user.orgId);
  const evalOrg = await one<{ id: string }>("SELECT id FROM orgs WHERE slug = 'eval-lab'");
  const lastEval = roleAtLeast(user.role, "admin") && evalOrg
    ? await one<{ id: string; metrics_json: string | null; started_at: string }>(
      "SELECT id, metrics_json, started_at FROM evaluation_runs WHERE org_id = ? ORDER BY started_at DESC LIMIT 1",
      evalOrg.id,
    )
    : await one<{ id: string; metrics_json: string | null; started_at: string }>(
      "SELECT id, metrics_json, started_at FROM evaluation_runs WHERE org_id = ? ORDER BY started_at DESC LIMIT 1",
      user.orgId,
    );
  const backlogRuns = new Map(await Promise.all(backlog.rows.map(async (doc) => [doc.id, await latestRun(user.orgId, doc.id)] as const)));
  const evalMetrics = lastEval?.metrics_json ? safeJsonParse<{ fieldNormalizedAccuracy?: number; cases?: number }>(lastEval.metrics_json, {}) : null;
  const reviewDecisions = await all<{ id: string; action: string; created_at: string; reviewer_name: string | null; document_id: string; title: string }>(
    `SELECT r.id, r.action, r.created_at, u.name AS reviewer_name, r.document_id, d.title
     FROM review_decisions r LEFT JOIN users u ON u.id = r.reviewer_id JOIN documents d ON d.id = r.document_id
     WHERE r.org_id = ? ORDER BY r.created_at DESC LIMIT 5`,
    user.orgId,
  );

  return (
    <>
      <PageHeader
        eyebrow={user.orgName}
        title="Operations overview"
        description="Track ingestion, processing, verification and review. AI output is never treated as trusted data without evidence and a human decision."
        actions={
          <>
            <Link href="/documents/upload" className="btn btn-primary">Upload documents</Link>
            <Link href="/evaluation" className="btn">Evaluation</Link>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Stat label="Processing" value={kpis.processing} hint="Documents in the pipeline" tone={kpis.processing > 0 ? "warn" : "default"} />
        <Stat label="Awaiting review" value={kpis.needsReview} hint="Human decision required" tone={kpis.needsReview > 0 ? "warn" : "default"} />
        <Stat label="Approved" value={kpis.approved} hint="Evidence + review complete" tone="good" />
        <Stat label="Open rule errors" value={kpis.openErrors} hint="Blocking approval" tone={kpis.openErrors > 0 ? "danger" : "default"} />
        <Stat label="Queue depth" value={queue.pending + queue.leased} hint={`${queue.leased} leased · ${queue.dead} dead`} tone={queue.dead > 0 ? "danger" : "default"} />
        <Stat label="Avg stage time" value={kpis.avgStageMs ? `${(kpis.avgStageMs / 1000).toFixed(1)}s` : "—"} hint="Completed stages, 7 days" />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-[1.55fr_1fr]">
        <Card>
          <div className="mb-3 flex items-end justify-between">
            <div>
              <h2 className="section-title">Review backlog</h2>
              <p className="text-[0.76rem] text-ink-500">Highest-value work first: documents whose extraction is complete but unverified.</p>
            </div>
            <Link href="/documents?status=needs_review" className="text-[0.76rem] font-semibold text-accent hover:underline">View all</Link>
          </div>
          {backlog.rows.length === 0 ? (
            <EmptyState title="No documents awaiting review" description="Processed documents will appear here with their validation state and evidence coverage." />
          ) : (
            <ul className="divide-y divide-ink-100">
              {backlog.rows.map((doc) => {
                const run = backlogRuns.get(doc.id);
                const classification = run?.classification_json ? safeJsonParse<{ confidence?: number }>(run.classification_json, {}) : null;
                return (
                  <li key={doc.id} className="py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <Link href={`/documents/${doc.id}`} className="truncate text-[0.86rem] font-medium hover:underline">{doc.title}</Link>
                        <p className="mt-0.5 text-[0.72rem] text-ink-500">
                          {doc.category ?? "unclassified"} · {doc.page_count ?? "?"} pages · {doc.fields_total} fields
                          {classification?.confidence !== undefined ? ` · classifier ${formatPercent(classification.confidence, 0)}` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {doc.open_errors > 0 ? <span className="chip chip-red">{doc.open_errors} errors</span> : null}
                        <StatusBadge status={doc.status} />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="section-title mb-3">Processing health</h2>
            <dl className="space-y-2 text-[0.8rem]">
              <div className="flex justify-between"><dt className="text-ink-500">Extraction provider</dt><dd className="font-medium">{provider.activeProvider}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-500">Model / version</dt><dd className="mono">{provider.activeModel}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-500">Live provider configured</dt><dd>{provider.liveModelConfigured ? "yes" : "no (offline rules)"}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-500">Provider failures (24h)</dt><dd className={providerFailures > 0 ? "text-danger" : ""}>{providerFailures}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-500">Dead-letter jobs</dt><dd className={queue.dead > 0 ? "text-danger" : ""}>{queue.dead}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-500">Oldest pending</dt><dd>{queue.oldestPendingAgeSeconds !== null ? `${queue.oldestPendingAgeSeconds}s` : "—"}</dd></div>
            </dl>
            <div className="mt-3 border-t border-ink-100 pt-3">
              <p className="mb-1 text-[0.68rem] font-semibold uppercase tracking-wider text-ink-400">Workers</p>
              {!roleAtLeast(user.role, "admin") ? (
                <p className="text-[0.78rem] text-ink-500">Worker details require the admin role.</p>
              ) : workers.length === 0 ? <p className="text-[0.78rem] text-ink-500">No worker heartbeat recorded.</p> : (
                <ul className="space-y-1 text-[0.75rem]">
                  {workers.map((w) => (
                    <li key={w.id} className="flex items-center justify-between gap-2">
                      <span className="mono truncate" title={w.id}>{w.mode} · pid {w.pid}</span>
                      <StatusBadge status={w.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <p className="mt-3 rounded-md bg-ink-50 p-2 text-[0.7rem] leading-relaxed text-ink-500">{provider.note}</p>
          </Card>

          <Card>
            <h2 className="section-title mb-2">Latest evaluation</h2>
            {lastEval ? (
              <div className="space-y-1 text-[0.8rem]">
                <p className="muted">{formatDateTime(lastEval.started_at)} · synthetic dataset</p>
                <p className="text-[1.4rem] font-semibold tracking-tight">{evalMetrics?.fieldNormalizedAccuracy !== undefined ? formatPercent(evalMetrics.fieldNormalizedAccuracy) : "—"}</p>
                <p className="text-ink-500">field accuracy over {evalMetrics?.cases ?? "?"} cases</p>
                <Link className="mt-2 inline-block text-[0.76rem] font-semibold text-accent hover:underline" href={`/evaluation/${lastEval.id}`}>Open results</Link>
              </div>
            ) : (
              <p className="text-[0.8rem] text-ink-500">No evaluation has been executed yet. Run the benchmark to measure extraction quality.</p>
            )}
          </Card>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.55fr_1fr]">
        <Card padded={false}>
          <div className="flex items-center justify-between px-5 pb-3 pt-5">
            <h2 className="section-title">Recent documents</h2>
            <Link href="/documents" className="text-[0.76rem] font-semibold text-accent hover:underline">Document library</Link>
          </div>
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr><th>Document</th><th>Category</th><th>Status</th><th>Updated</th></tr>
              </thead>
              <tbody>
                {recent.rows.length === 0 ? (
                  <tr><td colSpan={4} className="p-6 text-center text-ink-500">No documents yet. Upload a PDF to start the pipeline.</td></tr>
                ) : recent.rows.map((doc) => (
                  <tr key={doc.id}>
                    <td><Link href={`/documents/${doc.id}`} className="font-medium hover:underline">{doc.title}</Link><p className="text-[0.7rem] text-ink-400">{doc.original_filename}</p></td>
                    <td>{doc.category ?? "—"}</td>
                    <td><StatusBadge status={doc.status} /></td>
                    <td className="whitespace-nowrap text-ink-500">{formatDateTime(doc.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="section-title mb-3">Stage durations</h2>
            {stages.length === 0 ? <p className="text-[0.8rem] text-ink-500">No completed stages yet.</p> : (
              <ul className="space-y-2">
                {stages.slice(0, 5).map((s) => (
                  <li key={s.stage} className="flex items-center justify-between text-[0.8rem]">
                    <span className="capitalize">{s.stage}</span>
                    <span className="tabular text-ink-500">avg {(s.avg_ms / 1000).toFixed(2)}s · max {(s.max_ms / 1000).toFixed(2)}s</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <h2 className="section-title mb-3">Review activity</h2>
            {reviewDecisions.length === 0 ? <p className="text-[0.8rem] text-ink-500">No review decisions recorded.</p> : (
              <ul className="space-y-2 text-[0.78rem]">
                {reviewDecisions.map((d) => (
                  <li key={d.id} className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate">{d.action.replace(/_/g, " ")}</p>
                      <Link href={`/documents/${d.document_id}`} className="truncate text-[0.7rem] text-ink-500 hover:underline">{d.title}</Link>
                    </div>
                    <span className="shrink-0 text-[0.68rem] text-ink-400">{d.reviewer_name ?? "system"}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
