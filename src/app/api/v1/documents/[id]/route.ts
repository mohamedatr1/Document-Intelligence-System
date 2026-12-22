import { errors } from "@/lib/errors";
import { requireApiKey, requireApiScope } from "@/lib/auth/session";
import { json } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { getDocumentDetail } from "@/lib/documents/queries";
import { safeJsonParse } from "@/lib/util";

export const runtime = "nodejs";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const principal = await requireApiKey(_request);
    requireApiScope(principal, "read");
    const { id } = await ctx.params;
    const detail = await getDocumentDetail(principal.orgId, id);
    if (!detail) throw errors.notFound("Document not found");
    return json({
      document: {
        id: detail.doc.id,
        title: detail.doc.title,
        status: detail.doc.status,
        category: detail.doc.category,
        categoryConfidence: detail.doc.category_confidence,
        versionId: detail.currentVersion?.id,
        versionNo: detail.currentVersion?.version_no,
        sha256: detail.currentVersion?.sha256,
        pages: detail.currentVersion?.page_count,
        createdAt: detail.doc.created_at,
        approvedAt: detail.doc.approved_at,
      },
      pipeline: detail.run
        ? { id: detail.run.id, status: detail.run.status, stage: detail.run.stage, provider: detail.run.provider, schema: detail.run.schema_key, startedAt: detail.run.started_at, finishedAt: detail.run.finished_at, error: detail.run.error ? "Pipeline failed; see processing history for diagnostics" : null }
        : null,
      fields: detail.fields.map((f) => ({
        path: f.field_path,
        label: f.label,
        value: f.currentValue,
        originalValue: f.normalized_text,
        status: f.status,
        corrected: f.corrected,
        confidence: f.confidence,
        validationStatus: f.validation_status,
        evidenceStatus: f.evidence_status,
        evidence: f.evidence.map((e) => ({ page: e.page_no, snippet: e.snippet, bbox: safeJsonParse(e.bbox_json, null), verified: Boolean(e.verified), source: e.source_kind })),
      })),
      validations: detail.validations.map((v) => ({ rule: v.rule_code, severity: v.severity, passed: Boolean(v.passed), fieldPath: v.field_path, message: v.message })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
