import { headers } from "next/headers";
import { requirePageUser } from "@/lib/auth/page-auth";
import { roleAtLeast } from "@/lib/auth/session";
import { listDocuments } from "@/lib/documents/queries";
import { Card, PageHeader } from "@/components/ui";
import { UploadForm } from "@/components/upload-form";

export const dynamic = "force-dynamic";

export default async function UploadPage() {
  const user = await requirePageUser();
  const recent = await listDocuments(user.orgId, { limit: 100 });
  const canUpload = roleAtLeast(user.role, "reviewer");
  const requestHeaders = await headers();
  const origin = `${requestHeaders.get("x-forwarded-proto") ?? "http"}://${requestHeaders.get("host") ?? "localhost:3000"}`;

  return (
    <>
      <PageHeader
        title="Upload & ingestion"
        description="Manual, batch and API ingestion share the same validation and pipeline. Everything is treated as untrusted input."
      />

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <Card>
          <h2 className="section-title mb-4">New upload</h2>
          {canUpload ? (
            <UploadForm orgId={user.orgId} documents={recent.rows.map((d) => ({ id: d.id, title: d.title, version: 1 }))} />
          ) : (
            <p className="rounded-md border border-ink-200 bg-ink-50 p-4 text-[0.82rem] text-ink-600">
              Your role is read-only. Ask an administrator to grant reviewer access to ingest documents.
            </p>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="section-title mb-2">What is enforced</h2>
            <ul className="space-y-2 text-[0.8rem] text-ink-600">
              <li>• MIME type is sniffed from bytes; PDF, PNG, JPEG, DOCX, XLSX, CSV, TSV, TXT, MD and JSON are supported.</li>
              <li>• DOCX and XLSX text/tables are extracted directly from the Office XML; XLSX formats (dates, currency, percentages) are applied and XLSX invoices auto-classify from content with a tabular fallback. CSV/TSV is parsed as tabular rows without OCR.</li>
              <li>• PDFs are parsed and page-counted; PDF, DOCX and XLSX are rejected if corrupt or encrypted.</li>
              <li>• Images are decoded and bounded by a pixel budget.</li>
              <li>• SHA-256 content hashing deduplicates identical uploads.</li>
              <li>• Files are stored outside the web root under hashed names.</li>
              <li>• Embedded PDF JavaScript is never executed.</li>
              <li>• Uploads and rejections are written to the audit log.</li>
            </ul>
          </Card>

          <Card>
            <h2 className="section-title mb-2">API ingestion</h2>
            <p className="text-[0.78rem] text-ink-500">Create an API key in Settings. Keys are shown once and stored only as SHA-256 hashes.</p>
            <pre className="mt-2 overflow-x-auto rounded-md bg-ink-900 p-3 text-[0.7rem] leading-relaxed text-ink-100">{`curl -X POST ${origin}/api/v1/documents \\
  -H "Authorization: Bearer di_..." \\
  -H "X-Filename: invoice-001.pdf" \\
  -H "Content-Type: application/pdf" \\
  -H "Idempotency-Key: batch-42-invoice-001" \\
  --data-binary @invoice-001.pdf`}</pre>
            <p className="mt-2 text-[0.72rem] text-ink-500">Reusing the same idempotency key returns the original result instead of reprocessing.</p>
          </Card>

          <Card>
            <h2 className="section-title mb-2">Synthetic data</h2>
            <p className="text-[0.78rem] leading-relaxed text-ink-600">
              The evaluation dataset is generated locally and labelled <span className="mono">[synthetic]</span> in its ground-truth files. Do not upload real customer documents to external model providers without an approved data-handling decision.
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}
