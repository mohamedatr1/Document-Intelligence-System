import Link from "next/link";
import { requirePageUser } from "@/lib/auth/page-auth";
import { roleAtLeast } from "@/lib/auth/session";
import { listQueue, listWorkers } from "@/lib/documents/queries";
import { queueStats } from "@/lib/observability/metrics";
import { config } from "@/lib/config";
import { Card, EmptyState, PageHeader, Stat, formatDateTime } from "@/components/ui";
import { StatusBadge, humanize } from "@/components/status-badge";
import { ReclaimButton } from "@/components/reclaim-button";

export const dynamic = "force-dynamic";

const STATUS_FILTERS = ["all", "pending", "leased", "dead", "done"];

export default async function QueuePage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const sp = await props.searchParams;
  const status = typeof sp.status === "string" && STATUS_FILTERS.includes(sp.status) ? sp.status : "all";
  const stats = await queueStats(user.orgId);
  const jobs = await listQueue(user.orgId, status);
  const workers = await listWorkers();

  return (
    <>
      <PageHeader
        title="Processing queue"
        description="Durable, lease-based jobs persisted in the database. A crashed worker never loses a document: its lease expires and the stage is retried with backoff."
        actions={roleAtLeast(user.role, "admin") ? <ReclaimButton /> : null}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Pending" value={stats.pending} hint="Waiting for a worker" />
        <Stat label="Leased" value={stats.leased} hint="Currently executing" tone={stats.leased > 0 ? "warn" : "default"} />
        <Stat label="Dead-letter" value={stats.dead} hint="Retry budget exhausted" tone={stats.dead > 0 ? "danger" : "default"} />
        <Stat label="Oldest pending" value={stats.oldestPendingAgeSeconds !== null ? `${stats.oldestPendingAgeSeconds}s` : "—"} hint="Queue latency signal" />
        <Stat label="Lease duration" value={`${Math.round(config.worker.leaseMs / 1000)}s`} hint={`Heartbeat every ${Math.round(config.worker.heartbeatMs / 1000)}s`} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card padded={false}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3">
            <h2 className="section-title">Jobs</h2>
            <div className="flex flex-wrap gap-1">
              {STATUS_FILTERS.map((s) => (
                <Link key={s} href={`/queue?status=${s}`} className={`btn btn-sm ${status === s ? "btn-primary" : ""}`}>{s}</Link>
              ))}
            </div>
          </div>
          {jobs.length === 0 ? (
            <div className="p-6"><EmptyState title="No jobs in this state" description="Upload a document to enqueue the inspect → classify → extract → validate → finalize pipeline." /></div>
          ) : (
            <div className="overflow-x-auto">
              <table className="table">
                <thead><tr><th>Document</th><th>Stage</th><th>Status</th><th>Attempts</th><th>Duration</th><th>Created</th><th>Error</th></tr></thead>
                <tbody>
                  {jobs.map((j) => (
                    <tr key={j.id}>
                      <td><Link href={`/documents/${j.document_id}`} className="font-medium hover:underline">{j.document_title}</Link><p className="mono text-[0.66rem] text-ink-400">{j.pipeline_run_id}</p></td>
                      <td className="capitalize">{j.stage}</td>
                      <td><StatusBadge status={j.status} /></td>
                      <td className="tabular">{j.attempts}/{j.max_attempts}</td>
                      <td className="tabular">{j.duration_ms !== null ? `${(j.duration_ms / 1000).toFixed(2)}s` : "—"}</td>
                      <td className="whitespace-nowrap text-ink-500">{formatDateTime(j.created_at)}</td>
                      <td className="max-w-[280px] text-[0.74rem] text-danger">{j.last_error ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="section-title mb-2">Workers</h2>
            {workers.length === 0 ? <p className="text-[0.8rem] text-ink-500">No heartbeats recorded.</p> : (
              <ul className="space-y-2 text-[0.76rem]">
                {workers.map((w) => (
                  <li key={w.id} className="rounded-md border border-ink-200 p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="mono truncate text-[0.68rem]" title={w.id}>{w.mode} · {w.pid}</span>
                      <StatusBadge status={w.status} />
                    </div>
                    <p className="mt-1 text-ink-500">last heartbeat {formatDateTime(w.last_heartbeat_at)}</p>
                    <p className="text-ink-500">{w.jobs_completed} done · {w.jobs_failed} failed</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <h2 className="section-title mb-2">Reliability model</h2>
            <ul className="space-y-1.5 text-[0.78rem] leading-relaxed text-ink-600">
              <li>• Each stage is a row in <span className="mono">jobs</span> with a unique idempotency key per run and stage.</li>
              <li>• Claiming a job increments attempts and sets a lease; a heartbeat extends it during OCR or model calls.</li>
              <li>• Expired leases are reclaimed and the stage retried up to {config.worker.maxAttempts} attempts with exponential backoff.</li>
              <li>• Exhausted retries move the job to dead-letter and mark the run failed; completed OCR pages are preserved.</li>
              <li>• Reprocessing creates a new run with a pointer to the previous run; results are never silently replaced.</li>
            </ul>
          </Card>
        </div>
      </div>

      <p className="mt-3 text-[0.72rem] text-ink-500">
        Stage lifecycle: {["inspect", "classify", "extract", "validate", "finalize"].map(humanize).join(" → ")}. Extraction is skipped when the classifier abstains.
      </p>
    </>
  );
}
