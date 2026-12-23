import { createHmac } from "node:crypto";
import { config } from "../config";
import { all, one, run as sqlRun, withTransaction } from "../db/client";
import { errors } from "../errors";
import { normalizeCurrencyValue, normalizeStringValue, parseAmount, parseDateValue } from "../extraction/normalize";
import { evaluateRules, passedChecks, type FieldSnapshot } from "../validation/rules";
import { allFieldDefs, getSchema } from "../extraction/schemas";
import { OVERRIDE_CATEGORIES } from "./categories";
import { recordAudit } from "../observability/audit";
import { recordMetric } from "../observability/metrics";
import { newId, nowIso, safeJsonParse, sha256Hex } from "../util";
import type { AuthUser } from "../auth/session";
import { roleAtLeast } from "../auth/session";
import { loadPages } from "../pipeline/stages";
import { enqueuePipelineRun, cancelPipelineRun } from "../pipeline/queue";
import { resolveDefaultProviderKey } from "../extraction/ai-settings";
import { publishJob } from "../pipeline/queue-transport";
import {
  fieldById, getDocumentRow, latestCorrections, latestRun, listDecisions, listEvidence, listFields, listPages,
  listValidations, resolveFields, type DecisionRow, type FieldRow, type ValidationRow,
} from "./queries";

type Db = ReturnType<typeof getDocumentRow>;

function requireReviewer(user: AuthUser): void {
  if (!roleAtLeast(user.role, "reviewer")) throw errors.forbidden("Reviewer role required");
}

function auditHash(value: unknown): string {
  return sha256Hex(JSON.stringify(value ?? null)).slice(0, 16);
}

function auditNoteLength(note: string | null | undefined): number {
  return note ? note.trim().length : 0;
}

function signSnapshot(snapshotHash: string): string {
  const secret = config.security.approvalSigningKey;
  if (!secret) return "";
  return createHmac("sha256", secret).update(snapshotHash, "utf8").digest("hex");
}

export function verifyApprovalSignature(snapshotHash: string, signature: string | null): boolean {
  if (!signature) return false;
  const secret = config.security.approvalSigningKey;
  if (!secret) return false;
  const expected = signSnapshot(snapshotHash);
  if (expected.length !== signature.length) return false;
  // Constant-time comparison without importing timingSafeEqual at module top for clarity.
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

async function currentResolved(orgId: string, docId: string) {
  const doc = await getDocumentRow(orgId, docId);
  if (!doc) throw errors.notFound("Document not found");
  const run = await latestRun(orgId, docId);
  if (!run) throw errors.conflict("Document has no pipeline run");
  const fields = await listFields(run.id);
  const corrections = await latestCorrections(doc.current_version_id!);
  const validations = await listValidations(run.id);
  const resolved = resolveFields(fields, await listEvidence(fields.map((f) => f.id)), corrections, validations);
  return { doc, run, fields, resolved, validations };
}

function parseCorrectedValue(dataType: string, raw: string): { value: unknown; display: string } {
  const text = raw.trim();
  if (!text) throw errors.validation("Correction cannot be empty");
  if (dataType === "number") {
    const parsed = parseAmount(text);
    if (parsed.value === null) throw errors.validation(`"${text}" is not a valid number`);
    if (parsed.ambiguous) throw errors.validation(`"${text}" has ambiguous decimal separators; enter an unambiguous amount`);
    return { value: parsed.value, display: String(parsed.value) };
  }
  if (dataType === "date") {
    const parsed = parseDateValue(text);
    if (parsed.value === null) throw errors.validation(parsed.ambiguous ? "Date is ambiguous; enter an ISO date (YYYY-MM-DD)" : "Date could not be parsed; use ISO format");
    return { value: parsed.value, display: parsed.value };
  }
  if (dataType === "currency") {
    const parsed = normalizeCurrencyValue(text);
    if (parsed.value === null) throw errors.validation("Currency must be a 3-letter ISO code");
    return { value: parsed.value, display: parsed.value };
  }
  const parsed = normalizeStringValue(text);
  if (parsed.value === null) throw errors.validation("Text value is empty");
  return { value: parsed.value, display: parsed.value };
}

export async function recomputeValidation(orgId: string, docId: string): Promise<{ errors: number; warnings: number; issues: number }> {
  const doc = await getDocumentRow(orgId, docId);
  if (!doc || !doc.current_version_id) throw errors.notFound("Document not found");
  const run = await latestRun(orgId, docId);
  if (!run) throw errors.conflict("Document has no pipeline run");

  const fields = await listFields(run.id);
  const corrections = await latestCorrections(doc.current_version_id);
  const resolved = resolveFields(fields, new Map(), corrections, []);
  const pages = await loadPages(doc.current_version_id);
  const schema = run.schema_key ? getSchema(run.schema_key) ?? null : null;

  const snapshots: FieldSnapshot[] = resolved.map((f) => ({
    path: f.field_path,
    label: f.label,
    dataType: f.data_type,
    normalizedValue: f.currentValue,
    evidenceStatus: f.corrected ? "supported" : f.evidence_status,
    validationStatus: f.corrected ? (f.validation_status === "invalid" ? "valid" : f.validation_status) : f.validation_status,
    method: f.corrected ? "human" : f.method,
    isRequired: Boolean(f.is_required),
    groupKey: f.group_key,
  }));

  const duplicate = schema?.documentType === "invoice"
    ? await findDuplicateInvoiceForReview(orgId, doc.id, snapshots)
    : null;

  const ruleInput = {
    schema,
    fields: snapshots,
    pages,
    document: { id: doc.id, category: doc.category, categoryConfidence: doc.category_confidence },
    classificationAbstained: safeJsonParse<{ abstained?: boolean } | null>(run.classification_json, null)?.abstained ?? !schema,
    duplicateInvoice: duplicate,
  };
  const issues = evaluateRules(ruleInput);
  const failedCodes = new Set(issues.filter((i) => !i.passed).map((i) => i.ruleCode));
  const passed = passedChecks(ruleInput).filter((p) => !failedCodes.has(p.ruleCode));

  await withTransaction(async () => {
    await sqlRun("DELETE FROM validation_results WHERE pipeline_run_id = ?", run.id);
    for (const issue of [...issues, ...passed]) {
      await sqlRun(
        `INSERT INTO validation_results (id, org_id, document_id, document_version_id, pipeline_run_id, rule_code, severity, field_path, message, passed, details_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        newId("val"), orgId, doc.id, doc.current_version_id, run.id, issue.ruleCode, issue.severity,
        issue.fieldPath ?? null, issue.message, issue.passed ? 1 : 0,
        issue.details ? JSON.stringify(issue.details) : null, nowIso(),
      );
    }
    const flagged = new Set(issues.filter((i) => !i.passed && i.severity === "error" && i.fieldPath).map((i) => i.fieldPath));
    for (const path of flagged) {
      await sqlRun(
        "UPDATE extracted_fields SET status='needs_review', updated_at=? WHERE pipeline_run_id=? AND field_path=? AND status='approved'",
        nowIso(), run.id, path,
      );
    }
  });

  const failed = issues.filter((i) => !i.passed);
  await recordMetric(orgId, "review.revalidated", failed.length, "rule");
  return {
    errors: failed.filter((i) => i.severity === "error").length,
    warnings: failed.filter((i) => i.severity === "warning").length,
    issues: failed.length,
  };
}

async function findDuplicateInvoiceForReview(orgId: string, documentId: string, fields: FieldSnapshot[]) {
  const number = fields.find((f) => f.path === "invoice_number" && f.normalizedValue);
  if (!number) return null;
  const supplier = fields.find((f) => f.path === "supplier_name" && f.normalizedValue);
  const rows = await all<{ id: string; title: string }>(
    `SELECT DISTINCT d.id, d.title FROM extracted_fields f JOIN documents d ON d.id = f.document_id
     WHERE f.org_id = ? AND f.field_path = 'invoice_number' AND f.document_id <> ? AND d.deleted_at IS NULL
       AND f.pipeline_run_id = (SELECT id FROM pipeline_runs p WHERE p.document_id = d.id ORDER BY p.created_at DESC LIMIT 1)
       AND lower(f.normalized_text) = lower(?)
       AND (CAST(? AS TEXT) IS NULL OR EXISTS (SELECT 1 FROM extracted_fields s WHERE s.document_id = f.document_id AND s.pipeline_run_id = f.pipeline_run_id AND s.field_path='supplier_name' AND lower(s.normalized_text)=lower(?)))
     LIMIT 1`,
    orgId, documentId, String(number.normalizedValue), supplier ? String(supplier.normalizedValue) : null, supplier ? String(supplier.normalizedValue) : "",
  );
  return rows[0] ? { documentId: rows[0].id, title: rows[0].title } : null;
}

export async function applyFieldDecision(input: {
  orgId: string;
  user: AuthUser;
  fieldId: string;
  action: "approve" | "reject" | "correct";
  value?: string;
  reason?: string;
}) {
  requireReviewer(input.user);
  const field = await fieldById(input.orgId, input.fieldId);
  if (!field) throw errors.notFound("Field not found");
  const doc = await getDocumentRow(input.orgId, field.document_id);
  if (!doc) throw errors.notFound("Document not found");
  if (doc.deleted_at) throw errors.conflict("Document is deleted");
  if (doc.status === "approved") throw errors.conflict("Document is already approved; reopen review before changing fields");
  if (doc.current_version_id !== field.document_version_id) throw errors.conflict("Field belongs to an older document version");

  const current = await currentResolved(input.orgId, doc.id);
  const target = current.resolved.find((f) => f.id === input.fieldId);
  if (!target) throw errors.notFound("Field not found in the current run");
  const now = nowIso();

  if (input.action === "correct") {
    if (!input.value) throw errors.validation("A corrected value is required");
    const parsed = parseCorrectedValue(field.data_type, input.value);
    if (!input.reason || input.reason.trim().length < 3) throw errors.validation("A short reason is required when correcting a value");
    await withTransaction(async () => {
      await sqlRun(
        `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, field_id, reviewer_id, action, old_value, new_value, reason, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        newId("rev"), input.orgId, doc.id, doc.current_version_id, field.id, input.user.id, "correct_field",
        JSON.stringify(target.currentValue), JSON.stringify(parsed.value), input.reason!.trim().slice(0, 500), now,
      );
      await sqlRun("UPDATE extracted_fields SET status='needs_review', validation_status=?, updated_at=? WHERE id=?", parsed.value === null ? "invalid" : "valid", now, field.id);
    });
    await recomputeValidation(input.orgId, doc.id);
    await recordAudit({
      orgId: input.orgId,
      actor: { type: "user", id: input.user.id },
      action: "field.corrected",
      entityType: "extracted_field",
      entityId: field.id,
      metadata: { documentId: doc.id, path: field.field_path, originalHash: auditHash(target.currentValue), correctedHash: auditHash(parsed.value), reasonLength: auditNoteLength(input.reason) },
    });
    await recordMetric(input.orgId, "review.correction", 1, "field");
    return { ok: true, status: "needs_review" };
  }

  if (input.action === "approve") {
    if (target.currentValue === null || target.currentValue === undefined || target.currentText === "—") {
      throw errors.validation("Cannot approve a field without a value; correct it or reject it");
    }
    if (target.validation_status === "invalid") throw errors.validation("Correct the structurally invalid value before approving");
    if (!target.corrected && target.evidence_status === "unsupported") {
      throw errors.validation("This value has no verifiable source evidence. Correct it manually or reject it.");
    }
    if (!target.corrected && target.evidence_status === "none") {
      throw errors.validation("This value has no evidence reference. Correct it manually or reject it.");
    }
    if (!target.corrected && target.evidence_status === "weak" && !input.reason) {
      throw errors.validation("Evidence for this field is weak; provide a review note to acknowledge it before approving");
    }
    await withTransaction(async () => {
      await sqlRun("UPDATE extracted_fields SET status='approved', updated_at=? WHERE id=?", now, field.id);
      await sqlRun(
        `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, field_id, reviewer_id, action, old_value, new_value, reason, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        newId("rev"), input.orgId, doc.id, doc.current_version_id, field.id, input.user.id, "approve_field",
        target.currentText, target.currentText, input.reason?.trim().slice(0, 500) ?? null, now,
      );
    });
    await recomputeValidation(input.orgId, doc.id);
    await recordAudit({
      orgId: input.orgId,
      actor: { type: "user", id: input.user.id },
      action: "field.approved",
      entityType: "extracted_field",
      entityId: field.id,
      metadata: { documentId: doc.id, path: field.field_path, valueHash: auditHash(target.currentValue), evidenceStatus: target.evidence_status, corrected: target.corrected },
    });
    return { ok: true, status: "approved" };
  }

  await withTransaction(async () => {
    await sqlRun("UPDATE extracted_fields SET status='rejected', updated_at=? WHERE id=?", now, field.id);
    await sqlRun(
      `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, field_id, reviewer_id, action, old_value, new_value, reason, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      newId("rev"), input.orgId, doc.id, doc.current_version_id, field.id, input.user.id, "reject_field",
      target.currentText, null, input.reason?.trim().slice(0, 500) ?? null, now,
    );
  });
  await recomputeValidation(input.orgId, doc.id);
  await recordAudit({
    orgId: input.orgId,
    actor: { type: "user", id: input.user.id },
    action: "field.rejected",
    entityType: "extracted_field",
    entityId: field.id,
    metadata: { documentId: doc.id, path: field.field_path, reasonLength: auditNoteLength(input.reason) },
  });
  return { ok: true, status: "rejected" };
}

export type ApprovalReadiness = {
  ready: boolean;
  blockers: string[];
  warnings: string[];
  requiredTotal: number;
  requiredApproved: number;
  openErrors: number;
};

export async function approvalReadiness(orgId: string, docId: string): Promise<ApprovalReadiness> {
  const doc = await getDocumentRow(orgId, docId);
  if (!doc) throw errors.notFound("Document not found");
  const run = await latestRun(orgId, docId);
  if (!run) return { ready: false, blockers: ["No pipeline run"], warnings: [], requiredTotal: 0, requiredApproved: 0, openErrors: 0 };
  const { resolved, validations } = await currentResolved(orgId, docId);
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (run.status !== "completed") blockers.push(`Pipeline run is ${run.status}`);
  if (doc.deleted_at) blockers.push("Document is deleted");
  if (!doc.current_version_id) blockers.push("Document has no current version");

  const required = resolved.filter((f) => f.is_required);
  const requiredApproved = required.filter((f) => f.status === "approved");
  const schema = run.schema_key ? getSchema(run.schema_key) : undefined;
  const schemaRequiredCount = schema ? allFieldDefs(schema).filter((field) => field.required).length : 0;
  if (schema && schemaRequiredCount > 0 && required.length === 0) {
    blockers.push("Required schema fields were not extracted; reprocess or correct the document manually");
  }
  for (const f of required) {
    if (f.status !== "approved") blockers.push(`Required field "${f.label}" is ${f.status.replace("_", " ")}`);
    if (f.currentValue === null || f.currentValue === undefined) blockers.push(`Required field "${f.label}" has no value`);
  }
  for (const f of resolved) {
    if (f.status === "rejected" && f.is_required) blockers.push(`Required field "${f.label}" was rejected`);
    if (!f.corrected && f.evidence_status === "unsupported" && f.status !== "rejected") {
      blockers.push(`"${f.label}" has unsupported evidence and has not been corrected or rejected`);
    }
  }
  const openErrors = validations.filter((v) => v.passed === 0 && v.severity === "error");
  for (const v of openErrors) blockers.push(`${v.rule_code}: ${v.message}`);
  warnings.push(...validations.filter((v) => v.passed === 0 && v.severity === "warning").map((v) => `${v.rule_code}: ${v.message}`));

  // Categories whose schema intentionally has no required fields (generic) or is a parsed
  // tabular document can be approved at document level once the reviewer resolves all blockers.
  const noRequiredFieldApprovalAllowed = schema
    ? schemaRequiredCount === 0
    : doc.category === "tabular";
  return {
    ready: blockers.length === 0 && (required.length > 0 || noRequiredFieldApprovalAllowed),
    blockers,
    warnings,
    requiredTotal: required.length,
    requiredApproved: requiredApproved.length,
    openErrors: openErrors.length,
  };
}

export async function approveDocument(input: { orgId: string; user: AuthUser; docId: string; note?: string }) {
  requireReviewer(input.user);
  const doc = await getDocumentRow(input.orgId, input.docId);
  if (!doc) throw errors.notFound("Document not found");
  if (doc.status === "approved") throw errors.conflict("Document is already approved");
  const readiness = await approvalReadiness(input.orgId, input.docId);
  if (!readiness.ready) throw errors.validation("Document is not ready for approval", { blockers: readiness.blockers });

  const approvalId = newId("apr");
  const now = nowIso();

  const approved = await withTransaction(async () => {
    const freshDoc = await getDocumentRow(input.orgId, input.docId);
    if (!freshDoc) throw errors.notFound("Document not found");
    if (freshDoc.status === "approved") throw errors.conflict("Document is already approved");

    // Re-check inside the write transaction so a concurrent field rejection cannot be approved.
    const freshReadiness = await approvalReadiness(input.orgId, input.docId);
    if (!freshReadiness.ready) throw errors.validation("Document is not ready for approval", { blockers: freshReadiness.blockers });

    const { run, resolved, validations } = await currentResolved(input.orgId, input.docId);
    const snapshot = {
      documentId: freshDoc.id,
      versionId: freshDoc.current_version_id,
      runId: run.id,
      category: freshDoc.category,
      approvedBy: input.user.id,
      approvedAt: now,
      fields: resolved.map((f) => ({
        path: f.field_path,
        value: f.currentValue,
        corrected: f.corrected,
        status: f.status,
        evidencePage: f.evidence[0]?.page_no ?? null,
        evidenceSnippet: f.evidence[0]?.snippet ?? null,
        evidenceVerified: f.evidence[0]?.verified ?? 0,
      })),
      validations: validations.map((v) => ({ rule: v.rule_code, severity: v.severity, passed: Boolean(v.passed) })),
      note: input.note ?? null,
    };
    const hash = sha256Hex(JSON.stringify(snapshot));
    const signature = signSnapshot(hash);

    const updated = await sqlRun(
      "UPDATE documents SET status='approved', approved_at=?, approved_by=?, updated_at=? WHERE id=? AND org_id=? AND status<>'approved' AND deleted_at IS NULL",
      now, input.user.id, now, freshDoc.id, input.orgId,
    );
    if (!updated.changes) throw errors.conflict("Document is already approved");

    await sqlRun(
      `INSERT INTO approvals (id, org_id, document_id, document_version_id, pipeline_run_id, approved_by, approved_at, note, snapshot_json, snapshot_hash, signature)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      approvalId, input.orgId, freshDoc.id, freshDoc.current_version_id, run.id, input.user.id, now,
      input.note?.slice(0, 1000) ?? null, JSON.stringify(snapshot), hash, signature || null,
    );
    await sqlRun(
      `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, reviewer_id, action, old_value, new_value, reason, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      newId("rev"), input.orgId, freshDoc.id, freshDoc.current_version_id, input.user.id, "approve_document", freshDoc.status, "approved", input.note ?? null, now,
    );
    return { approvalId, snapshotHash: hash, signature, runId: run.id, versionId: freshDoc.current_version_id, fieldCount: resolved.length };
  });

  await recordAudit({
    orgId: input.orgId,
    actor: { type: "user", id: input.user.id },
    action: "document.approved",
    entityType: "document",
    entityId: doc.id,
    metadata: { approvalId, snapshotHash: approved.snapshotHash, versionId: approved.versionId, runId: approved.runId, fields: approved.fieldCount },
  });
  await recordMetric(input.orgId, "review.approved_document", 1, "document");
  return { ok: true, approvalId, snapshotHash: approved.snapshotHash, signature: approved.signature };
}

export async function requestChanges(input: { orgId: string; user: AuthUser; docId: string; note: string; action?: "request_changes" | "reject_document" }) {
  requireReviewer(input.user);
  const doc = await getDocumentRow(input.orgId, input.docId);
  if (!doc) throw errors.notFound("Document not found");
  if (doc.deleted_at) throw errors.conflict("Document is deleted");
  if (doc.status === "approved") throw errors.conflict("Document is already approved; reopen review before requesting changes or rejecting it");
  if (!input.note.trim()) throw errors.validation("A note is required");
  const action = input.action ?? "request_changes";
  const now = nowIso();
  await withTransaction(async () => {
    await sqlRun(
      `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, reviewer_id, action, old_value, new_value, reason, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      newId("rev"), input.orgId, doc.id, doc.current_version_id, input.user.id, action, doc.status,
      action === "reject_document" ? "reviewed" : "needs_review", input.note.slice(0, 1000), now,
    );
    await sqlRun("UPDATE documents SET status=?, updated_at=? WHERE id=?", action === "reject_document" ? "reviewed" : "needs_review", now, doc.id);
  });
  await recordAudit({
    orgId: input.orgId,
    actor: { type: "user", id: input.user.id },
    action: action === "reject_document" ? "document.rejected" : "document.changes_requested",
    entityType: "document",
    entityId: doc.id,
    metadata: { noteLength: auditNoteLength(input.note) },
  });
  return { ok: true };
}

export type Actor = { id: string; type: "user" | "api_key" | "system"; role?: AuthUser["role"] };

export async function reprocessDocument(input: { orgId: string; actor: Actor; docId: string; providerKey?: string; category?: string | null }) {
  if (input.actor.type === "user" && input.actor.role && !roleAtLeast(input.actor.role, "reviewer")) {
    throw errors.forbidden("Reviewer role required");
  }
  const doc = await getDocumentRow(input.orgId, input.docId);
  if (!doc) throw errors.notFound("Document not found");
  if (doc.deleted_at) throw errors.conflict("Document is deleted");
  if (!doc.current_version_id) throw errors.conflict("Document has no current version");
  const previous = await latestRun(input.orgId, doc.id);
  if (previous && ["queued", "running"].includes(previous.status)) throw errors.conflict("A run is already active; cancel it before reprocessing");

  const allowed = OVERRIDE_CATEGORIES.map((category) => category.value) as string[];
  if (input.category && !allowed.includes(input.category)) throw errors.validation("Unknown category");
  if (input.providerKey && !["heuristic", "openai", "opencode-go"].includes(input.providerKey)) throw errors.validation("Unknown extraction provider");
  const latestVersion = await listPages(doc.current_version_id);
  if (!latestVersion.length) throw errors.conflict("Document has not been inspected yet; re-ingest the file");
  const defaultProviderKey = input.providerKey ?? await resolveDefaultProviderKey(input.orgId);

  const queued = await withTransaction(async () => {
    // Reprocessing a previously approved version invalidates that approval; the decision is auditable.
    await sqlRun("UPDATE approvals SET revoked_at = ?, revoked_by = ? WHERE document_version_id = ? AND revoked_at IS NULL", nowIso(), input.actor.id, doc.current_version_id);
    await sqlRun("UPDATE documents SET status='processing', category=COALESCE(?, category), approved_at=NULL, approved_by=NULL, updated_at=? WHERE id=?", input.category ?? null, nowIso(), doc.id);
    await sqlRun("UPDATE extracted_fields SET status='superseded', updated_at=? WHERE document_version_id=? AND status IN ('extracted','needs_review')", nowIso(), doc.current_version_id);
    return enqueuePipelineRun({
      orgId: input.orgId,
      documentId: doc.id,
      documentVersionId: doc.current_version_id!,
      triggeredBy: `${input.actor.type}:${input.actor.id}`,
      providerKey: defaultProviderKey,
      requestedCategory: input.category ?? null,
      attemptOfRunId: previous?.id ?? null,
    });
  });
  await publishJob(queued.jobId, { idempotencyKey: queued.jobId });

  await recordAudit({
    orgId: input.orgId,
    actor: { type: input.actor.type === "system" ? "system" : input.actor.type, id: input.actor.type === "system" ? null : input.actor.id },
    action: "document.reprocessed",
    entityType: "document",
    entityId: doc.id,
    metadata: { runId: queued.runId, previousRunId: previous?.id ?? null, category: input.category ?? null, provider: input.providerKey ?? previous?.provider },
  });
  return { ok: true, runId: queued.runId };
}

export async function cancelRun(orgId: string, user: AuthUser, runId: string) {
  requireReviewer(user);
  const result = await cancelPipelineRun(orgId, runId, user.id);
  await recordAudit({ orgId, actor: { type: "user", id: user.id }, action: "run.cancel_requested", entityType: "pipeline_run", entityId: runId, metadata: result });
  return result;
}

export async function reopenDocument(input: { orgId: string; user: AuthUser; docId: string; note?: string }) {
  requireReviewer(input.user);
  const doc = await getDocumentRow(input.orgId, input.docId);
  if (!doc) throw errors.notFound("Document not found");
  if (doc.status !== "approved") throw errors.conflict("Only approved documents can be reopened");
  const now = nowIso();
  await withTransaction(async () => {
    await sqlRun("UPDATE approvals SET revoked_at = ?, revoked_by = ? WHERE document_id = ? AND revoked_at IS NULL", now, input.user.id, doc.id);
    await sqlRun("UPDATE documents SET status='needs_review', approved_at=NULL, approved_by=NULL, updated_at=? WHERE id=?", now, doc.id);
    await sqlRun(
      `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, reviewer_id, action, old_value, new_value, reason, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      newId("rev"), input.orgId, doc.id, doc.current_version_id, input.user.id, "reopen", "approved", "needs_review", input.note?.slice(0, 1000) ?? null, now,
    );
  });
  await recordAudit({
    orgId: input.orgId,
    actor: { type: "user", id: input.user.id },
    action: "document.reopened",
    entityType: "document",
    entityId: doc.id,
    metadata: { noteLength: auditNoteLength(input.note) },
  });
  return { ok: true };
}

export async function addDocumentNote(input: { orgId: string; user: AuthUser; docId: string; note: string }) {
  requireReviewer(input.user);
  const doc = await getDocumentRow(input.orgId, input.docId);
  if (!doc || !doc.current_version_id) throw errors.notFound("Document not found");
  const now = nowIso();
  await withTransaction(async () => {
    await sqlRun(
      `INSERT INTO review_decisions (id, org_id, document_id, document_version_id, reviewer_id, action, old_value, new_value, reason, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      newId("rev"), input.orgId, doc.id, doc.current_version_id, input.user.id, "note", null, null, input.note.slice(0, 1000), now,
    );
  });
  await recordAudit({
    orgId: input.orgId,
    actor: { type: "user", id: input.user.id },
    action: "document.note_added",
    entityType: "document",
    entityId: doc.id,
    metadata: { noteLength: auditNoteLength(input.note) },
  });
  return { ok: true };
}

export async function softDeleteDocument(orgId: string, user: AuthUser, docId: string) {
  if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
  const doc = await getDocumentRow(orgId, docId);
  if (!doc) throw errors.notFound("Document not found");
  const now = nowIso();
  await withTransaction(async () => {
    await sqlRun("UPDATE documents SET deleted_at=?, status='deleted', updated_at=? WHERE id=?", now, now, docId);
    await sqlRun("UPDATE jobs SET status='canceled', updated_at=? WHERE org_id=? AND pipeline_run_id IN (SELECT id FROM pipeline_runs WHERE document_id=?) AND status='pending'", now, orgId, docId);
    await sqlRun("UPDATE pipeline_runs SET status='canceled', updated_at=? WHERE document_id=? AND status IN ('queued','running')", now, docId);
  });
  await recordAudit({ orgId, actor: { type: "user", id: user.id }, action: "document.deleted", entityType: "document", entityId: docId, metadata: { soft: true } });
  return { ok: true };
}

export async function listDocumentDecisions(orgId: string, docId: string, versionId: string): Promise<DecisionRow[]> {
  void docId;
  return listDecisions(orgId, versionId);
}

export function hoursSince(iso: string | null): number | null {
  if (!iso) return null;
  return (Date.now() - new Date(iso).getTime()) / 3_600_000;
}

export function fieldSummary(fields: ReturnType<typeof resolveFields>) {
  return {
    total: fields.length,
    approved: fields.filter((f) => f.status === "approved").length,
    needsReview: fields.filter((f) => f.status === "needs_review" || f.status === "extracted").length,
    rejected: fields.filter((f) => f.status === "rejected").length,
    corrected: fields.filter((f) => f.corrected).length,
    unsupported: fields.filter((f) => f.evidence_status === "unsupported" || f.evidence_status === "none").length,
  };
}

export type ResolvedFieldView = ReturnType<typeof resolveFields>[number];
export type ValidationView = ValidationRow;
export type DecisionView = DecisionRow;
export type DocumentRowView = NonNullable<Db>;
export type FieldRowView = FieldRow;
