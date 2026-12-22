import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { one, run } from "@/lib/db/client";
import { ingest, setup, clearOrgDocuments, caseByKey, resolvedFieldsFor, userFor, type TestOrg } from "./helpers";
import {
  approvalReadiness, applyFieldDecision, approveDocument, reopenDocument, requestChanges, reprocessDocument, softDeleteDocument,
} from "@/lib/documents/review-service";
import { runExtraction } from "@/lib/extraction/engine";
import { getSchema } from "@/lib/extraction/schemas";
import { loadPages } from "@/lib/pipeline/stages";
import { approvalReadiness as readinessAgain } from "@/lib/documents/review-service";
import { listDecisions, listValidations } from "@/lib/documents/queries";

let org: TestOrg;
let reviewer: ReturnType<typeof userFor>;

beforeAll(async () => {
  const seeded = await setup();
  org = seeded.northwind;
  reviewer = userFor("reviewer@northwind.test");
  clearOrgDocuments(org.orgId);
});

beforeEach(() => {
  clearOrgDocuments(org.orgId);
});

function approveRequiredFields(documentId: string): void {
  const required = resolvedFieldsFor(documentId, org.orgId).resolved.filter((f) => f.is_required);
  for (const field of required) {
    if (field.status === "approved") continue;
    applyFieldDecision({ orgId: org.orgId, user: reviewer, fieldId: field.id, action: "approve", reason: "Verified against page" });
  }
}

describe("human review", () => {
  it("preserves the original extraction when a reviewer corrects a value", async () => {
    const result = await ingest(caseByKey("inv_inconsistent_totals"), org);
    const { fields } = resolvedFieldsFor(result.documentId, org.orgId);
    const subtotal = fields.find((f) => f.field_path === "subtotal")!;
    const original = subtotal.normalized_json;
    expect(original).toBe("1120");

    const decision = applyFieldDecision({
      orgId: org.orgId,
      user: reviewer,
      fieldId: subtotal.id,
      action: "correct",
      value: "1,125.50",
      reason: "Page shows 1,125.50; OCR dropped the 5",
    });
    expect(decision.status).toBe("needs_review");

    const after = one<{ normalized_json: string; status: string }>("SELECT normalized_json, status FROM extracted_fields WHERE id = ?", subtotal.id)!;
    expect(after.normalized_json).toBe("1120"); // original extraction untouched
    const current = resolvedFieldsFor(result.documentId, org.orgId).resolved.find((f) => f.id === subtotal.id)!;
    expect(current.currentValue).toBe(1125.5);
    expect(current.corrected).toBe(true);
    expect(current.correctionReason).toContain("OCR");

    const decisions = listDecisions(org.orgId, result.versionId);
    const correction = decisions.find((d) => d.action === "correct_field" && d.field_id === subtotal.id);
    expect(correction).toBeDefined();
    expect(correction?.old_value).toBe("1120");
    expect(correction?.new_value).toBe("1125.5");
  }, 120_000);

  it("blocks approval of a field whose evidence is unsupported", async () => {
    const result = await ingest(caseByKey("inv_missing_total"), org);
    const { fields } = resolvedFieldsFor(result.documentId, org.orgId);
    const supplier = fields.find((f) => f.field_path === "supplier_name")!;
    run("UPDATE extracted_fields SET evidence_status='unsupported' WHERE id = ?", supplier.id);
    expect(() => applyFieldDecision({ orgId: org.orgId, user: reviewer, fieldId: supplier.id, action: "approve" })).toThrow(/no verifiable source evidence/i);
    run("UPDATE extracted_fields SET evidence_status='supported' WHERE id = ?", supplier.id);
  }, 120_000);

  it("blocks document approval until every required field is approved", async () => {
    const result = await ingest(caseByKey("inv_missing_total"), org);
    const readiness = approvalReadiness(org.orgId, result.documentId);
    expect(readiness.ready).toBe(false);
    expect(readiness.blockers.some((b) => /Total/.test(b) || /total/.test(b))).toBe(true);
    expect(() => approveDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId, note: "should fail" })).toThrow(/not ready/i);
  }, 120_000);

  it("approves a document after corrections and required-field approvals, producing a snapshot", async () => {
    const result = await ingest(caseByKey("inv_inconsistent_totals"), org);
    const { resolved } = resolvedFieldsFor(result.documentId, org.orgId);
    const total = resolved.find((f) => f.field_path === "total_amount")!;

    // Correct the inconsistent total so subtotal + tax reconciles (1120 + 212.8 = 1332.8).
    applyFieldDecision({
      orgId: org.orgId, user: reviewer, fieldId: total.id, action: "correct", value: "1332.80",
      reason: "Supplier confirmed the correct total; page total was erroneous",
    });
    const issues = listValidations(result.pipelineRunId!);
    expect(issues.some((v) => v.rule_code === "INV-TOTAL-002" && !v.passed)).toBe(false);

    const required = resolvedFieldsFor(result.documentId, org.orgId).resolved.filter((f) => f.is_required);
    for (const field of required) {
      if (field.status === "approved") continue;
      applyFieldDecision({ orgId: org.orgId, user: reviewer, fieldId: field.id, action: "approve", reason: "Verified against page" });
    }

    const readiness = readinessAgain(org.orgId, result.documentId);
    expect(readiness.ready).toBe(true);

    const approval = approveDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Acceptance approval" });
    expect(approval.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    const doc = one<{ status: string; approved_at: string }>("SELECT status, approved_at FROM documents WHERE id = ?", result.documentId)!;
    expect(doc.status).toBe("approved");
    expect(doc.approved_at).toBeTruthy();

    // Approved documents are immutable through the field-review API.
    const anyField = resolved[0];
    expect(() => applyFieldDecision({ orgId: org.orgId, user: reviewer, fieldId: anyField.id, action: "approve" })).toThrow(/already approved/i);

    // Double approval must not create a second snapshot: the unique partial index and update guard reject it.
    expect(() => approveDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId, note: "second click" })).toThrow(/already approved/i);
    const approvals = one<{ c: number }>("SELECT COUNT(*) c FROM approvals WHERE document_version_id=? AND revoked_at IS NULL", result.versionId)!;
    expect(approvals.c).toBe(1);
  }, 180_000);

  it("requires reopening an approved document before review actions can change it", async () => {
    const result = await ingest(caseByKey("inv_clean_basic"), org);
    approveRequiredFields(result.documentId);
    const approval = approveDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Initial approval" });
    expect(approval.approvalId).toBeTruthy();
    const before = one<{ status: string; approved_at: string | null; approved_by: string | null }>(
      "SELECT status, approved_at, approved_by FROM documents WHERE id = ?", result.documentId,
    )!;
    expect(before.status).toBe("approved");

    expect(() => requestChanges({
      orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Please change something",
    })).toThrow(/already approved.*reopen/i);
    expect(() => requestChanges({
      orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Rejecting", action: "reject_document",
    })).toThrow(/already approved.*reopen/i);

    const after = one<{ status: string; approved_at: string | null; approved_by: string | null }>(
      "SELECT status, approved_at, approved_by FROM documents WHERE id = ?", result.documentId,
    )!;
    expect(after).toEqual(before);
    expect(one<{ c: number }>("SELECT COUNT(*) c FROM approvals WHERE document_id = ? AND revoked_at IS NULL", result.documentId)!.c).toBe(1);
    expect(one<{ c: number }>(
      "SELECT COUNT(*) c FROM review_decisions WHERE document_id = ? AND action IN ('request_changes','reject_document')", result.documentId,
    )!.c).toBe(0);
  }, 180_000);

  it("revokes the active approval on reopen, allows edits, and records a new snapshot", async () => {
    const result = await ingest(caseByKey("inv_clean_basic"), org);
    approveRequiredFields(result.documentId);
    const first = approveDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Initial approval" });

    reopenDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Supplier issued a corrected copy" });
    const reopened = one<{ status: string; approved_at: string | null; approved_by: string | null }>(
      "SELECT status, approved_at, approved_by FROM documents WHERE id = ?", result.documentId,
    )!;
    expect(reopened.status).toBe("needs_review");
    expect(reopened.approved_at).toBeNull();
    expect(reopened.approved_by).toBeNull();

    const revoked = one<{ revoked_at: string | null; revoked_by: string | null }>(
      "SELECT revoked_at, revoked_by FROM approvals WHERE id = ?", first.approvalId,
    )!;
    expect(revoked.revoked_at).toBeTruthy();
    expect(revoked.revoked_by).toBe(reviewer.id);
    expect(one<{ c: number }>("SELECT COUNT(*) c FROM approvals WHERE document_id = ? AND revoked_at IS NULL", result.documentId)!.c).toBe(0);
    expect(one<{ c: number }>(
      "SELECT COUNT(*) c FROM audit_events WHERE entity_id = ? AND action = 'document.reopened'", result.documentId,
    )!.c).toBe(1);

    const reopenDecision = one<{ action: string; old_value: string | null; new_value: string | null; reason: string | null }>(
      "SELECT action, old_value, new_value, reason FROM review_decisions WHERE document_id = ? AND action = 'reopen' ORDER BY created_at DESC LIMIT 1",
      result.documentId,
    )!;
    expect(reopenDecision).toMatchObject({
      action: "reopen", old_value: "approved", new_value: "needs_review", reason: "Supplier issued a corrected copy",
    });
    expect(() => reopenDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId })).toThrow(/Only approved documents can be reopened/i);

    // Field decisions are accepted again after reopening, and re-approval creates a new snapshot.
    const field = resolvedFieldsFor(result.documentId, org.orgId).resolved.find((f) => f.field_path === "supplier_name")!;
    const decision = applyFieldDecision({
      orgId: org.orgId, user: reviewer, fieldId: field.id, action: "approve", reason: "Re-verified after reopen",
    });
    expect(decision.status).toBe("approved");
    const second = approveDocument({ orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Approved after reopen" });
    expect(second.approvalId).not.toBe(first.approvalId);
    expect(one<{ c: number }>("SELECT COUNT(*) c FROM approvals WHERE document_id = ?", result.documentId)!.c).toBe(2);
    expect(one<{ c: number }>("SELECT COUNT(*) c FROM approvals WHERE document_id = ? AND revoked_at IS NULL", result.documentId)!.c).toBe(1);
    expect(one<{ revoked_at: string | null }>("SELECT revoked_at FROM approvals WHERE id = ?", first.approvalId)!.revoked_at).toBeTruthy();
  }, 180_000);

  it("rejects review and reprocess mutations on a soft-deleted document", async () => {
    const admin = userFor("admin@northwind.test");
    const result = await ingest(caseByKey("inv_clean_basic"), org);
    softDeleteDocument(org.orgId, admin, result.documentId);

    expect(() => requestChanges({
      orgId: org.orgId, user: reviewer, docId: result.documentId, note: "Try to change",
    })).toThrow(/deleted/i);
    expect(() => reprocessDocument({
      orgId: org.orgId, actor: { id: reviewer.id, type: "user", role: "reviewer" }, docId: result.documentId,
    })).toThrow(/deleted/i);

    expect(one<{ status: string }>("SELECT status FROM documents WHERE id = ?", result.documentId)!.status).toBe("deleted");
    expect(one<{ c: number }>(
      "SELECT COUNT(*) c FROM pipeline_runs WHERE document_id = ? AND status IN ('queued','running')", result.documentId,
    )!.c).toBe(0);
  }, 120_000);

  it("prevents reviewers from another organisation from acting on a document", async () => {
    const result = await ingest(caseByKey("inv_clean_basic"), org);
    const { resolved } = resolvedFieldsFor(result.documentId, org.orgId);
    const foreignReviewer = userFor("admin@contoso.test");
    expect(foreignReviewer.orgId).not.toBe(org.orgId);
    expect(() => applyFieldDecision({
      orgId: foreignReviewer.orgId, user: foreignReviewer, fieldId: resolved[0].id, action: "approve",
    })).toThrow(/not found/i);
  }, 120_000);

  it("reprocessing creates a traceable new run and keeps previous results", async () => {
    const result = await ingest(caseByKey("inv_multipage"), org);
    const oldRun = result.pipelineRunId!;
    const reprocess = reprocessDocument({ orgId: org.orgId, actor: { id: reviewer.id, type: "user", role: "reviewer" }, docId: result.documentId });
    expect(reprocess.runId).not.toBe(oldRun);
    const newRun = one<{ attempt_of_run_id: string | null; status: string }>("SELECT attempt_of_run_id, status FROM pipeline_runs WHERE id = ?", reprocess.runId)!;
    expect(newRun.attempt_of_run_id).toBe(oldRun);
    const oldFields = one<{ c: number }>("SELECT COUNT(*) c FROM extracted_fields WHERE pipeline_run_id = ?", oldRun)!;
    expect(oldFields.c).toBeGreaterThan(0);
    const superseded = one<{ c: number }>("SELECT COUNT(*) c FROM extracted_fields WHERE pipeline_run_id = ? AND status = 'superseded'", oldRun)!;
    expect(superseded.c).toBeGreaterThan(0);
  }, 120_000);

  it("reuses a committed extraction on retry instead of deleting human corrections", async () => {
    const result = await ingest(caseByKey("inv_inconsistent_totals"), org);
    const { fields } = resolvedFieldsFor(result.documentId, org.orgId);
    const subtotal = fields.find((f) => f.field_path === "subtotal")!;
    applyFieldDecision({
      orgId: org.orgId, user: reviewer, fieldId: subtotal.id, action: "correct",
      value: "1,125.50", reason: "Verified on the supplier page",
    });
    const decisionsBefore = one<{ c: number }>("SELECT COUNT(*) c FROM review_decisions WHERE field_id=?", subtotal.id)!;
    expect(decisionsBefore.c).toBe(1);

    const schema = getSchema("invoice@1")!;
    const pages = loadPages(result.versionId);
    const reused = await runExtraction({
      orgId: org.orgId,
      pipelineRunId: result.pipelineRunId!,
      documentId: result.documentId,
      documentVersionId: result.versionId,
      schema,
      pages,
      providerKey: "heuristic",
      model: "heuristic-rules-v1",
      promptVersion: "1.0.0",
      documentType: "invoice",
    });
    expect((reused.diagnostics as { reusedExistingExtraction?: boolean }).reusedExistingExtraction).toBe(true);
    const decisionsAfter = one<{ c: number }>("SELECT COUNT(*) c FROM review_decisions WHERE field_id=?", subtotal.id)!;
    expect(decisionsAfter.c).toBe(1);
    const runs = one<{ c: number }>("SELECT COUNT(*) c FROM extraction_runs WHERE pipeline_run_id=?", result.pipelineRunId!)!;
    expect(runs.c).toBe(1);
    const stillCorrected = resolvedFieldsFor(result.documentId, org.orgId).resolved.find((f) => f.id === subtotal.id);
    expect(stillCorrected?.currentValue).toBe(1125.5);
  }, 180_000);
});
