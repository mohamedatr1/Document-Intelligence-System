import { getSessionUser, assertMfaSatisfied } from "@/lib/auth/session";
import { errors } from "@/lib/errors";
import { one } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { errorResponse } from "@/lib/errors";
import { buildApprovedFieldsCsv } from "@/lib/export/csv";
import { safeJsonParse } from "@/lib/util";

export const runtime = "nodejs";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    const url = new URL(request.url);
    const format = url.searchParams.get("format") === "csv" ? "csv" : "json";

    const detail = await getDocumentDetail(user.orgId, id);
    if (!detail || !detail.run) throw errors.notFound("Document not found");
    const approval = await one<{ id: string; approved_at: string; snapshot_hash: string; snapshot_json: string; approved_by: string }>(
      "SELECT id, approved_at, snapshot_hash, snapshot_json, approved_by FROM approvals WHERE document_version_id = ? AND revoked_at IS NULL ORDER BY approved_at DESC LIMIT 1",
      detail.currentVersion?.id ?? "",
    );
    if (!approval || detail.doc.status !== "approved") {
      throw errors.conflict("Only approved documents can be exported");
    }
    const snapshot = safeJsonParse<Record<string, unknown>>(approval.snapshot_json, {});

    if (format === "csv") {
      return new Response(buildApprovedFieldsCsv(detail.fields), {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${detail.doc.id}-approved.csv"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }

    const payload = {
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
    };
    // attachment disposition so browsers download the file instead of rendering the JSON inline.
    return new Response(`${JSON.stringify(payload, null, 2)}\n`, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${detail.doc.id}-approved.json"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
