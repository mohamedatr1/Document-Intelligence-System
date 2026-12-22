import Link from "next/link";
import { requirePageUser } from "@/lib/auth/page-auth";
import { roleAtLeast } from "@/lib/auth/session";
import { listCategories, listDocuments } from "@/lib/documents/queries";
import { Card, PageHeader } from "@/components/ui";
import { LibraryTable } from "@/components/library-table";

export const dynamic = "force-dynamic";

const STATUSES = ["all", "processing", "needs_review", "approved", "reviewed", "failed", "uploaded"];

export default async function DocumentsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const params = await props.searchParams;
  const status = typeof params.status === "string" ? params.status : "all";
  const category = typeof params.category === "string" ? params.category : "all";
  const q = typeof params.q === "string" ? params.q : "";
  const page = Math.max(1, Number(typeof params.page === "string" ? params.page : "1") || 1);
  const pageSize = 25;

  const categories = await listCategories(user.orgId);
  const { rows, total } = await listDocuments(user.orgId, { status, category, q, limit: pageSize, offset: (page - 1) * pageSize });
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const query = (overrides: Record<string, string | number>) => {
    const sp = new URLSearchParams({ status, category, q, page: String(page) });
    for (const [k, v] of Object.entries(overrides)) sp.set(k, String(v));
    return `/documents?${sp.toString()}`;
  };

  return (
    <>
      <PageHeader
        eyebrow={`${total} documents`}
        title="Document library"
        description="Persistent identities with version history, processing state and verification status. Duplicate uploads resolve to the existing document; new versions are explicit."
        actions={<Link href="/documents/upload" className="btn btn-primary">Upload</Link>}
      />

      <Card padded={false}>
        <form method="get" className="grid gap-3 border-b border-ink-100 p-4 md:grid-cols-[1.4fr_1fr_1fr_auto]">
          <label className="block">
            <span className="label">Search</span>
            <input className="input" name="q" defaultValue={q} placeholder="Title, filename or SHA-256" />
          </label>
          <label className="block">
            <span className="label">Status</span>
            <select className="select" name="status" defaultValue={status}>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="label">Category</span>
            <select className="select" name="category" defaultValue={category}>
              <option value="all">all</option>
              {categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </label>
          <div className="flex items-end gap-2">
            <button type="submit" className="btn btn-primary">Filter</button>
            <Link href="/documents" className="btn">Reset</Link>
          </div>
        </form>

        <LibraryTable
          rows={rows.map((r) => ({
            id: r.id, title: r.title, original_filename: r.original_filename, status: r.status, category: r.category,
            page_count: r.page_count, fields_total: r.fields_total, open_errors: r.open_errors,
            created_at: r.created_at, updated_at: r.updated_at, duplicate_of_document_id: r.duplicate_of_document_id,
          }))}
          canReprocess={roleAtLeast(user.role, "reviewer")}
          canDelete={roleAtLeast(user.role, "admin")}
        />

        <div className="flex items-center justify-between px-4 py-3 text-[0.78rem]">
          <p className="text-ink-500">Page {page} of {pages}</p>
          <div className="flex gap-2">
            {page > 1 ? <Link className="btn btn-sm" href={query({ page: page - 1 })}>Previous</Link> : null}
            {page < pages ? <Link className="btn btn-sm" href={query({ page: page + 1 })}>Next</Link> : null}
          </div>
        </div>
      </Card>
    </>
  );
}
