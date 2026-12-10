import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePageUser } from "@/lib/auth/page-auth";
import { roleAtLeast } from "@/lib/auth/session";
import { listAudit } from "@/lib/documents/queries";
import { safeJsonParse } from "@/lib/util";
import { Card, PageHeader, formatDateTime } from "@/components/ui";

export const dynamic = "force-dynamic";

const PREFIXES = ["all", "document.", "field.", "run.", "evaluation.", "api_key.", "settings.", "auth.", "queue."];

export default async function AuditPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  if (!roleAtLeast(user.role, "admin")) redirect("/");
  const sp = await props.searchParams;
  const action = typeof sp.action === "string" && PREFIXES.includes(sp.action) ? sp.action : "all";
  const events = listAudit(user.orgId, { action, limit: 200 });

  return (
    <>
      <PageHeader
        title="Audit history"
        description="Append-only record of ingestion, processing, review and administrative actions. Metadata is intentionally limited: document text and file contents are never written to logs or audit records."
      />

      <Card padded={false}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3">
          <h2 className="section-title">Events</h2>
          <div className="flex flex-wrap gap-1">
            {PREFIXES.map((p) => (
              <Link key={p} href={`/audit?action=${p}`} className={`btn btn-sm ${action === p ? "btn-primary" : ""}`}>{p.replace(".", "") || "all"}</Link>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Metadata</th></tr></thead>
            <tbody>
              {events.length === 0 ? <tr><td colSpan={5} className="p-6 text-center text-ink-500">No events recorded for this filter.</td></tr> : events.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap text-ink-500">{formatDateTime(e.created_at)}</td>
                  <td className="text-[0.76rem]">{e.actor_name ?? e.actor_type}{e.actor_id ? <p className="mono text-[0.64rem] text-ink-400">{e.actor_id.slice(0, 18)}</p> : null}</td>
                  <td className="mono text-[0.72rem]">{e.action}</td>
                  <td className="text-[0.74rem]">
                    {e.entity_type === "document" ? <Link href={`/documents/${e.entity_id}`} className="text-accent hover:underline">document</Link> : e.entity_type}
                    <p className="mono text-[0.64rem] text-ink-400">{e.entity_id.slice(0, 18)}</p>
                  </td>
                  <td className="max-w-[420px]">
                    {e.metadata_json ? (
                      <details>
                        <summary className="cursor-pointer text-[0.7rem] text-ink-500">View</summary>
                        <pre className="mt-1 max-h-40 overflow-auto rounded bg-ink-50 p-2 text-[0.66rem] text-ink-600">{JSON.stringify(safeJsonParse(e.metadata_json, {}), null, 2)}</pre>
                      </details>
                    ) : <span className="text-ink-400">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
