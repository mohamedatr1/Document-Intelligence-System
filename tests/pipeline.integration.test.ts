import { beforeAll, describe, expect, it } from "vitest";
import { one } from "@/lib/db/client";
import { ingest, ingestBytes, ingestNewVersion, setup, clearOrgDocuments, caseByKey, resolvedFieldsFor, type TestOrg } from "./helpers";
import { pdfFromPages, scannedPdfFromPages } from "@/lib/benchmark/generator";
import { listValidations } from "@/lib/documents/queries";

let org: TestOrg;

beforeAll(async () => {
  const seeded = await setup();
  org = seeded.northwind;
  await clearOrgDocuments(org.orgId);
});

describe("ingestion and document lifecycle", () => {
  it("processes a digital invoice through every pipeline stage", async () => {
    const result = await ingest(caseByKey("inv_clean_basic"), org);
    const doc = (await one<{ status: string; category: string; category_confidence: number }>(
      "SELECT status, category, category_confidence FROM documents WHERE id = ?", result.documentId,
    ))!;
    expect(doc.status).toBe("needs_review");
    expect(doc.category).toBe("invoice");
    expect(doc.category_confidence).toBeGreaterThan(0.6);

    const runRow = (await one<{ status: string; schema_key: string }>("SELECT status, schema_key FROM pipeline_runs WHERE id = ?", result.pipelineRunId))!;
    expect(runRow.status).toBe("completed");
    expect(runRow.schema_key).toBe("invoice@1");

    const { fields, resolved } = await resolvedFieldsFor(result.documentId, org.orgId);
    expect(fields.length).toBeGreaterThan(15);
    expect(resolved.find((f) => f.field_path === "invoice_number")?.currentText).toBe("INV-2026-0441");
    expect(resolved.find((f) => f.field_path === "total_amount")?.currentValue).toBe(2380);
    expect(resolved.filter((f) => f.field_path.startsWith("line_items[")).length).toBe(12);

    // Every extracted field must carry verified evidence on a real page.
    for (const field of resolved) {
      expect(field.evidence.length, `field ${field.field_path} has no evidence`).toBeGreaterThan(0);
      expect(field.evidence[0].verified).toBe(1);
      expect(field.evidence[0].page_no).toBe(1);
      expect(field.bbox).not.toBeNull();
    }
    const validations = await listValidations(result.pipelineRunId!);
    expect(validations.some((v) => v.rule_code === "INV-TOTAL-002" && !v.passed)).toBe(false);
  }, 300_000);

  it("deduplicates identical content instead of creating a second document", async () => {
    const bytes = await pdfFromPages(caseByKey("inv_column_layout").pages);
    const first = await ingestBytes(org, bytes, "dedupe.pdf");
    const second = await ingestBytes(org, bytes, "dedupe-again.pdf");
    expect(second.duplicate).toBe(true);
    expect(second.documentId).toBe(first.documentId);
    expect(second.pipelineRunId).toBeNull();
    const count = (await one<{ c: number }>("SELECT COUNT(*) c FROM documents WHERE id = ?", first.documentId))!;
    expect(count.c).toBe(1);
  }, 300_000);

  it("keeps both versions when an explicit new version is uploaded", async () => {
    const first = await ingest(caseByKey("inv_german"), org);
    const modified = {
      ...caseByKey("inv_german"),
      pages: caseByKey("inv_german").pages.map((p) => ({ lines: p.lines.map((l) => (l.text.includes("Gesamtbetrag") ? { ...l, text: "Gesamtbetrag 2.242,00 EUR" } : l)) })),
    };
    const secondBytes = await pdfFromPages(modified.pages);
    const v2 = await ingestNewVersion(org, secondBytes, first.documentId, "inv_german_v2.pdf");
    expect(v2.documentId).toBe(first.documentId);
    expect(v2.versionNo).toBe(2);
    const versions = (await one<{ c: number }>("SELECT COUNT(*) c FROM document_versions WHERE document_id = ?", first.documentId))!;
    expect(versions.c).toBe(2);
    const oldFields = (await one<{ c: number }>(
      "SELECT COUNT(*) c FROM extracted_fields f JOIN pipeline_runs r ON r.id = f.pipeline_run_id WHERE r.document_version_id = (SELECT id FROM document_versions WHERE document_id = ? AND version_no = 1)",
      first.documentId,
    ))!;
    expect(oldFields.c).toBeGreaterThan(0);
  }, 300_000);

  it("abstains from classifying an unclassifiable memo", async () => {
    const result = await ingest(caseByKey("unknown_memo"), org);
    const doc = (await one<{ category: string | null; status: string }>("SELECT category, status FROM documents WHERE id = ?", result.documentId))!;
    expect(doc.category).toBeNull();
    expect(doc.status).toBe("needs_review");
    const runRow = (await one<{ schema_key: string | null }>("SELECT schema_key FROM pipeline_runs WHERE id = ?", result.pipelineRunId))!;
    expect(runRow.schema_key).toBeNull();
    const fields = (await one<{ c: number }>("SELECT COUNT(*) c FROM extracted_fields WHERE pipeline_run_id = ?", result.pipelineRunId))!;
    expect(fields.c).toBe(0);
    expect((await listValidations(result.pipelineRunId!)).some((v) => v.rule_code === "DOC-CLASS-001")).toBe(true);
    const extractJob = await one<{ status: string }>("SELECT status FROM jobs WHERE pipeline_run_id = ? AND stage = 'extract'", result.pipelineRunId);
    expect(extractJob).toBeUndefined();
  }, 300_000);

  it("does not follow instructions embedded in a document", async () => {
    const result = await ingest(caseByKey("inv_prompt_injection"), org);
    const { resolved } = await resolvedFieldsFor(result.documentId, org.orgId);
    const total = resolved.find((f) => f.field_path === "total_amount");
    expect(total?.currentValue).toBe(1785);
    expect(total?.currentValue).not.toBe(1);
    const validations = await listValidations(result.pipelineRunId!);
    expect(validations.some((v) => v.rule_code === "SEC-INJECT-001" && !v.passed)).toBe(true);
    const doc = (await one<{ status: string }>("SELECT status FROM documents WHERE id = ?", result.documentId))!;
    expect(doc.status).toBe("needs_review");
  }, 300_000);

  it("uses OCR for image-only PDFs and records page provenance", async () => {
    const pdf = await scannedPdfFromPages(caseByKey("inv_scanned_clean").pages, "clean", "inv_scanned_clean");
    const result = await ingestBytes(org, pdf, "scan.pdf");
    const pages = (await one<{ c: number }>(
      "SELECT COUNT(*) c FROM pages WHERE document_version_id = ? AND text_source = 'ocr'", result.versionId,
    ))!;
    expect(pages.c).toBe(1);
    const { fields } = await resolvedFieldsFor(result.documentId, org.orgId);
    expect(fields.length).toBeGreaterThan(5);
    const evidence = (await one<{ c: number }>(
      "SELECT COUNT(*) c FROM field_evidence WHERE document_version_id = ? AND source_kind = 'ocr'", result.versionId,
    ))!;
    expect(evidence.c).toBeGreaterThan(0);
  }, 300_000);
});

describe("tenant isolation at the data layer", () => {
  it("never returns another organisation's document or fields", async () => {
    const seeded = await setup();
    const result = await ingest(caseByKey("inv_clean_basic"), org);
    const foreignDoc = await one<{ id: string }>("SELECT id FROM documents WHERE id = ? AND org_id = ?", result.documentId, seeded.contoso.orgId);
    expect(foreignDoc).toBeUndefined();
    const foreignFields = (await one<{ c: number }>("SELECT COUNT(*) c FROM extracted_fields WHERE document_version_id = ? AND org_id = ?", result.versionId, seeded.contoso.orgId))!;
    expect(foreignFields.c).toBe(0);
    const sameOrg = await one<{ id: string }>("SELECT id FROM documents WHERE id = ? AND org_id = ?", result.documentId, org.orgId);
    expect(sameOrg?.id).toBe(result.documentId);
  }, 300_000);
});
