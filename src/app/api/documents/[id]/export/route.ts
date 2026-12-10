import { getSessionUser, assertMfaSatisfied } from "@/lib/auth/session";
import { errors } from "@/lib/errors";
import { one } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { errorResponse } from "@/lib/errors";
import { safeJsonParse } from "@/lib/util";

export const runtime = "nodejs";

function csvEscape(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Neutralise spreadsheet formula injection from untrusted document content.
  if (/^\s*[=+@-]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const format = url.searchParams.get("format") === "csv" ? "csv" : "json";

    const detail = getDocumentDetail(user.orgId, id);
    if (!detail || !detail.run) throw errors.notFound("Document not found");
    const approval = one<{ id: string; approved_at: string; snapshot_hash: string; snapshot_json: string; approved_by: string }>(
      "SELECT id, approved_at, snapshot_hash, snapshot_json, approved_by FROM approvals WHERE document_version_id = ? AND revoked_at IS NULL ORDER BY approved_at DESC LIMIT 1",
      detail.currentVersion?.id ?? "",
    );
    if (!approval || detail.doc.status !== "approved") {
      throw errors.conflict("Only approved documents can be exported");
    }
    const snapshot = safeJsonParse<Record<string, unknown>>(approval.snapshot_json, {});

    if (format === "csv") {
      const rows = [["field_path", "label", "value", "status", "corrected", "evidence_page", "evidence_verified", "evidence_snippet"].join(",")];
      for (const f of detail.fields) {
        const ev = f.evidence[0];
        rows.push([
          f.field_path, f.label, f.currentText, f.status, String(f.corrected),
          ev?.page_no ?? "", ev?.verified ?? "", ev?.snippet ?? "",
        ].map(csvEscape).join(","));
      }
      return new Response(rows.join("\n"), {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${detail.doc.id}-approved.csv"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }

    return Response.json({
      document: {
        id: detail.doc.id,
        title: detail.doc.title,
        category: detail.doc.category,
        versionId: detail.currentVersion?.id,
        versionNo: detail.currentVersion?.version_no,
        sha256: detail.currentVersion?.sha256,
        approvedAt: approval.approved_at,
        snapshotHash: approval.snapshot_hash,
      },
      approval: { ...snapshot, snapshotHash: approval.snapshot_hash },
      fields: detail.fields.map((f) => ({
        path: f.field_path,
        label: f.label,
        value: f.currentValue,
        status: f.status,
        corrected: f.corrected,
        evidence: f.evidence.map((e) => ({ page: e.page_no, snippet: e.snippet, verified: Boolean(e.verified), source: e.source_kind })),
      })),
      validations: detail.validations.map((v) => ({ rule: v.rule_code, severity: v.severity, passed: Boolean(v.passed), message: v.message })),
    }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
