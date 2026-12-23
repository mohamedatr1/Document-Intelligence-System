import { all, one, run, withTransaction } from "../db/client";
import { classifyDocument, CLASSIFIER_VERSION, type ClassificationResult } from "../classification/classifier";
import { config } from "../config";
import type { PageText } from "../documents/layout";
import { inspectDocument } from "../documents/inspect";
import { XLSX_MIME } from "../documents/office";
import { getSchema } from "../extraction/schemas";
import { runExtraction } from "../extraction/engine";
import { resolveProviderRuntime, type AiProviderKey } from "../extraction/ai-settings";
import { getProvider } from "../extraction/providers/registry";
import { evaluateRules, passedChecks, type FieldSnapshot, type ValidationIssue } from "../validation/rules";
import { readBlob, putBlob, releaseBlob } from "../storage/blob-store";
import { recordMetric } from "../observability/metrics";
import { recordAudit } from "../observability/audit";
import { log } from "../observability/logging";
import { assertStorageQuota, lockOrgQuota } from "../org-quotas";
import { newId, nowIso, safeJsonParse, sha256Hex } from "../util";
import { errors } from "../errors";
import type { RunRow, Stage } from "./queue";

export type StageResult = { nextStage: Stage | null; skipExtract?: boolean; note?: string };

type PageRow = {
  page_no: number;
  width: number;
  height: number;
  text_source: "pdf_text" | "ocr" | "empty" | "mixed";
  text: string;
  lines_json: string;
  table_json: string | null;
  ocr_confidence: number | null;
};

export async function loadPages(versionId: string): Promise<PageText[]> {
  const rows = await all<PageRow>(
    "SELECT page_no, width, height, text_source, text, lines_json, table_json, ocr_confidence FROM pages WHERE document_version_id = ? ORDER BY page_no",
    versionId,
  );
  return rows.map((r) => ({
    pageNo: r.page_no,
    width: r.width,
    height: r.height,
    source: r.text_source === "mixed" ? "pdf_text" : (r.text_source as PageText["source"]),
    text: r.text,
    lines: safeJsonParse<PageText["lines"]>(r.lines_json, []),
    confidence: r.ocr_confidence ?? undefined,
    table: r.table_json ? safeJsonParse<NonNullable<PageText["table"]> | null>(r.table_json, null) ?? undefined : undefined,
  }));
}

async function getVersion(orgId: string, versionId: string) {
  const row = await one<{
    id: string; document_id: string; org_id: string; blob_id: string; sha256: string; mime: string; size: number; page_count: number | null;
  }>("SELECT id, document_id, org_id, blob_id, sha256, mime, size, page_count FROM document_versions WHERE id = ? AND org_id = ?", versionId, orgId);
  if (!row) throw errors.notFound("Document version not found");
  return row;
}

async function getDocument(orgId: string, documentId: string) {
  const row = await one<{
    id: string; org_id: string; title: string; original_filename: string; status: string;
    category: string | null; category_confidence: number | null; current_version_id: string | null;
  }>("SELECT id, org_id, title, original_filename, status, category, category_confidence, current_version_id FROM documents WHERE id = ? AND org_id = ?", documentId, orgId);
  if (!row) throw errors.notFound("Document not found");
  return row;
}

export async function stageInspect(runRow: RunRow): Promise<StageResult> {
  const version = await getVersion(runRow.org_id, runRow.document_version_id);
  const bytes = await readBlob(version.blob_id);
  const actual = sha256Hex(bytes);
  if (actual !== version.sha256) {
    throw new Error("File integrity check failed: stored bytes do not match the registered SHA-256");
  }

  const t0 = Date.now();
  const inspected = await inspectDocument(bytes, version.mime);

  const oldPageImages = await all<{ image_blob_id: string | null }>(
    "SELECT image_blob_id FROM pages WHERE document_version_id = ? AND image_blob_id IS NOT NULL",
    version.id,
  );

  const pageRows: { pageNo: number; png: Buffer | null; width: number; height: number; textSource: string; text: string; lines: unknown; table: PageText["table"] | null; confidence: number | null }[] = [];
  for (const page of inspected.pages) {
    const image = inspected.images.find((i) => i.pageNo === page.pageNo);
    pageRows.push({
      pageNo: page.pageNo,
      png: image?.png ?? null,
      width: page.width,
      height: page.height,
      textSource: page.source,
      text: page.text,
      lines: page.lines,
      table: page.table ?? null,
      confidence: page.confidence ?? null,
    });
  }

  const oldBlobIds = oldPageImages.map((row) => row.image_blob_id).filter((id): id is string => Boolean(id));
  const pageImageBytes = pageRows.reduce((sum, page) => sum + (page.png?.byteLength ?? 0), 0);

  await withTransaction(async () => {
    await lockOrgQuota(runRow.org_id);
    if (pageImageBytes > 0) await assertStorageQuota(runRow.org_id, pageImageBytes);
    await run("DELETE FROM pages WHERE document_version_id = ?", version.id);
    for (const page of pageRows) {
      let imageBlobId: string | null = null;
      if (page.png) {
        const blob = await putBlob(page.png, "image/png", "page_image");
        imageBlobId = blob.id;
      }
      await run(
        `INSERT INTO pages (id, org_id, document_version_id, page_no, width, height, text_source, text, lines_json, table_json, char_count, ocr_confidence, image_blob_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        newId("pg"), runRow.org_id, version.id, page.pageNo, page.width, page.height, page.textSource,
        page.text, JSON.stringify(page.lines), page.table ? JSON.stringify(page.table) : null, page.text.length, page.confidence, imageBlobId, nowIso(),
      );
    }
    await run(
      "UPDATE document_versions SET page_count = ?, text_source = ? WHERE id = ?",
      inspected.numPages, inspected.textSource, version.id,
    );
    await run("UPDATE documents SET status='processing', updated_at=? WHERE id=?", nowIso(), version.document_id);
  });

  // Only now that the replacement pages are committed may the old images be released.
  // If the transaction rolled back, the previous pages and blobs remain intact.
  for (const blobId of oldBlobIds) await releaseBlob(blobId);

  await recordMetric(runRow.org_id, "pipeline.inspect_ms", Date.now() - t0, "ms", { pages: inspected.numPages, ocrPages: inspected.ocrPages });
  await recordMetric(runRow.org_id, "ocr.pages", inspected.ocrPages, "page");
  log.info("stage.inspect", {
    orgId: runRow.org_id, runId: runRow.id, pages: inspected.numPages,
    ocrPages: inspected.ocrPages, textSource: inspected.textSource, ms: Date.now() - t0,
  });
  return { nextStage: "classify" };
}

export async function stageClassify(runRow: RunRow): Promise<StageResult> {
  const doc = await getDocument(runRow.org_id, runRow.document_id);
  const pages = await loadPages(runRow.document_version_id);
  let classification: ClassificationResult;

  const tabularFallback = (evidence: string, reason: string): ClassificationResult => ({
    category: "tabular",
    confidence: 1,
    abstained: false,
    candidates: [{ category: "tabular", score: 1, evidence: [evidence], pageNo: pages[0]?.pageNo ?? 1 }],
    reasons: [reason],
  });

  if (runRow.requested_category) {
    classification = {
      category: runRow.requested_category,
      confidence: 1,
      abstained: false,
      candidates: [{ category: runRow.requested_category, score: 1, evidence: ["Manual category selected by a reviewer"], pageNo: null }],
      reasons: ["Category was explicitly selected by a reviewer; classifier was not used to override it"],
    };
  } else {
    const versionMeta = await one<{ mime: string }>(
      "SELECT mime FROM document_versions WHERE id = ? AND org_id = ?",
      runRow.document_version_id, runRow.org_id,
    );
    const mime = versionMeta?.mime ?? "";
    const isDelimited = mime === "text/csv" || mime === "text/tab-separated-values";
    if (isDelimited) {
      classification = tabularFallback(
        "Delimited source file parsed directly as tabular rows/columns",
        "Source file is delimited tabular data; OCR and invoice classification were not applied",
      );
    } else if (mime === XLSX_MIME) {
      const detected = classifyDocument(pages, doc.original_filename);
      const recognized = detected.category !== "unknown" && !detected.abstained ? getSchema(`${detected.category}@1`) : undefined;
      if (detected.category !== "unknown" && !detected.abstained && recognized) {
        classification = detected;
      } else {
        classification = tabularFallback(
          "Spreadsheet parsed directly as tabular rows/columns",
          "Spreadsheet content did not match a document schema; parsed directly as tabular data",
        );
      }
    } else {
      classification = classifyDocument(pages, doc.original_filename);
    }
  }

  const schema = getSchema(`${classification.category}@1`);
  const schemaKey = classification.category !== "unknown" && schema ? schema.key : null;

  await run(
    "UPDATE pipeline_runs SET classification_json = ?, schema_key = ?, updated_at = ? WHERE id = ?",
    JSON.stringify({ ...classification, classifierVersion: CLASSIFIER_VERSION, requestedCategory: runRow.requested_category }),
    schemaKey, nowIso(), runRow.id,
  );
  await run(
    "UPDATE documents SET category = ?, category_confidence = ?, updated_at = ? WHERE id = ?",
    classification.category === "unknown" ? null : classification.category,
    classification.confidence, nowIso(), doc.id,
  );

  await recordMetric(runRow.org_id, "classify.confidence", Math.round(classification.confidence * 100), "percent", { category: classification.category });
  log.info("stage.classify", {
    runId: runRow.id, category: classification.category, confidence: classification.confidence,
    abstained: classification.abstained, schemaKey,
  });

  return {
    nextStage: schemaKey ? "extract" : "validate",
    skipExtract: !schemaKey,
    note: schemaKey ? undefined : "No schema applied; classification abstained or category is unknown",
  };
}

export async function stageExtract(runRow: RunRow): Promise<StageResult> {
  if (!runRow.schema_key) return { nextStage: "validate", note: "No schema; extraction skipped" };
  const schema = getSchema(runRow.schema_key);
  if (!schema) throw new Error(`Schema "${runRow.schema_key}" is not registered`);
  const doc = await getDocument(runRow.org_id, runRow.document_id);
  const pages = await loadPages(runRow.document_version_id);
  if (!pages.length) throw new Error("No page text is available; the inspect stage must complete before extraction");
  const provider = getProvider(runRow.provider);
  const runtime = await resolveProviderRuntime(runRow.org_id, runRow.provider as AiProviderKey);

  const classification = safeJsonParse<ClassificationResult | null>(runRow.classification_json, null);
  const extractionStartedAt = Date.now();
  const result = await runExtraction({
    orgId: runRow.org_id,
    pipelineRunId: runRow.id,
    documentId: doc.id,
    documentVersionId: runRow.document_version_id,
    schema,
    pages,
    providerKey: runRow.provider,
    model: runtime.model || provider.info.model,
    providerConfig: runtime.providerConfig,
    promptVersion: runRow.extractor_version,
    documentType: schema.documentType,
    classificationConfidence: classification?.confidence,
    fileName: doc.original_filename,
    sessionId: runRow.id,
  });

  await recordMetric(runRow.org_id, "extract.fields", result.fieldCount, "field", { provider: runRow.provider, schema: schema.key });
  await recordMetric(runRow.org_id, "extract.latency_ms", Date.now() - extractionStartedAt, "ms", { provider: runRow.provider });
  await recordMetric(runRow.org_id, "extract.evidence_supported", result.evidenceSupported, "field");
  log.info("stage.extract", {
    runId: runRow.id, provider: runRow.provider, schema: schema.key,
    fields: result.fieldCount, supported: result.evidenceSupported, status: result.status,
  });
  return { nextStage: "validate" };
}

async function loadFieldSnapshots(runId: string): Promise<FieldSnapshot[]> {
  const rows = await all<{
    field_path: string; label: string; data_type: string; normalized_json: string | null;
    evidence_status: FieldSnapshot["evidenceStatus"]; validation_status: FieldSnapshot["validationStatus"];
    method: string; is_required: number; group_key: string | null;
  }>(
    "SELECT field_path, label, data_type, normalized_json, evidence_status, validation_status, method, is_required, group_key FROM extracted_fields WHERE pipeline_run_id = ? ORDER BY group_key, field_path",
    runId,
  );
  return rows.map((r) => ({
    path: r.field_path,
    label: r.label,
    dataType: r.data_type,
    normalizedValue: safeJsonParse<unknown>(r.normalized_json, null),
    evidenceStatus: r.evidence_status,
    validationStatus: r.validation_status,
    method: r.method,
    isRequired: Boolean(r.is_required),
    groupKey: r.group_key,
  }));
}

async function findDuplicateInvoice(orgId: string, documentId: string, fields: FieldSnapshot[]): Promise<{ documentId: string; title: string } | null> {
  const numberField = fields.find((f) => f.path === "invoice_number" && f.normalizedValue);
  if (!numberField) return null;
  const number = String(numberField.normalizedValue);
  const supplierField = fields.find((f) => f.path === "supplier_name" && f.normalizedValue);
  const supplier = supplierField ? String(supplierField.normalizedValue) : null;

  const rows = await all<{ id: string; title: string }>(
    `SELECT DISTINCT d.id, d.title
     FROM extracted_fields f
     JOIN documents d ON d.id = f.document_id
     WHERE f.org_id = ? AND f.field_path = 'invoice_number' AND f.document_id <> ?
       AND d.deleted_at IS NULL
       AND f.pipeline_run_id = (SELECT id FROM pipeline_runs p WHERE p.document_id = d.id ORDER BY p.created_at DESC LIMIT 1)
       AND lower(f.normalized_text) = lower(?)
       AND (
         CAST(? AS TEXT) IS NULL OR EXISTS (
           SELECT 1 FROM extracted_fields s
           WHERE s.document_id = f.document_id AND s.pipeline_run_id = f.pipeline_run_id
             AND s.field_path = 'supplier_name' AND lower(s.normalized_text) = lower(?)
         )
       )
     LIMIT 3`,
    orgId, documentId, number, supplier, supplier ?? "",
  );
  return rows[0] ? { documentId: rows[0].id, title: rows[0].title } : null;
}

export async function stageValidate(runRow: RunRow): Promise<StageResult> {
  const doc = await getDocument(runRow.org_id, runRow.document_id);
  const pages = await loadPages(runRow.document_version_id);
  const schema = runRow.schema_key ? getSchema(runRow.schema_key) ?? null : null;
  const fields = await loadFieldSnapshots(runRow.id);
  const classification = safeJsonParse<ClassificationResult | null>(runRow.classification_json, null);
  const duplicateInvoice = schema?.documentType === "invoice" ? await findDuplicateInvoice(runRow.org_id, doc.id, fields) : null;

  const ruleInput = {
    schema,
    fields,
    pages,
    document: { id: doc.id, category: doc.category, categoryConfidence: doc.category_confidence },
    classificationAbstained: classification?.abstained ?? true,
    duplicateInvoice,
  };
  const issues: ValidationIssue[] = evaluateRules(ruleInput);

  if (!schema) {
    const idx = issues.findIndex((i) => i.ruleCode === "DOC-EXTRACT-001");
    if (idx >= 0) issues.splice(idx, 1);
  }

  const failed = issues.filter((i) => !i.passed);
  const failedCodes = new Set(failed.map((i) => i.ruleCode));
  const passed = passedChecks(ruleInput).filter((p) => !failedCodes.has(p.ruleCode));
  const errorsCount = failed.filter((i) => i.severity === "error").length;
  const warningsCount = failed.filter((i) => i.severity === "warning").length;

  await withTransaction(async () => {
    await run("DELETE FROM validation_results WHERE pipeline_run_id = ?", runRow.id);
    for (const issue of [...issues, ...passed]) {
      await run(
        `INSERT INTO validation_results (id, org_id, document_id, document_version_id, pipeline_run_id, rule_code, severity, field_path, message, passed, details_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        newId("val"), runRow.org_id, doc.id, runRow.document_version_id, runRow.id,
        issue.ruleCode, issue.severity, issue.fieldPath ?? null, issue.message, issue.passed ? 1 : 0,
        issue.details ? JSON.stringify(issue.details) : null, nowIso(),
      );
    }
    const flagged = new Set(failed.map((i) => i.fieldPath).filter(Boolean) as string[]);
    for (const path of flagged) {
      await run(
        "UPDATE extracted_fields SET status='needs_review', updated_at=? WHERE pipeline_run_id=? AND field_path=? AND status IN ('extracted')",
        nowIso(), runRow.id, path,
      );
    }
    const reviewRequired = failed.length > 0 || fields.some((f) => f.isRequired && (f.normalizedValue === null || f.normalizedValue === undefined));
    await run("UPDATE documents SET review_required = ?, updated_at = ? WHERE id = ?", reviewRequired ? 1 : 0, nowIso(), doc.id);
  });

  await recordMetric(runRow.org_id, "validation.errors", errorsCount, "rule");
  await recordMetric(runRow.org_id, "validation.warnings", warningsCount, "rule");
  log.info("stage.validate", { runId: runRow.id, errors: errorsCount, warnings: warningsCount, rules: issues.length });
  return { nextStage: "finalize" };
}

export async function stageFinalize(runRow: RunRow): Promise<StageResult> {
  const doc = await getDocument(runRow.org_id, runRow.document_id);
  const fieldCounts = await one<{ total: number; supported: number; unsupported: number }>(
    `SELECT COUNT(*) total,
            SUM(CASE WHEN evidence_status='supported' THEN 1 ELSE 0 END) supported,
            SUM(CASE WHEN evidence_status IN ('unsupported','none') THEN 1 ELSE 0 END) unsupported
     FROM extracted_fields WHERE pipeline_run_id = ?`,
    runRow.id,
  );
  const openErrors = (await one<{ c: number }>(
    "SELECT COUNT(*) c FROM validation_results WHERE pipeline_run_id = ? AND passed = 0 AND severity = 'error'",
    runRow.id,
  ))?.c ?? 0;

  await withTransaction(async () => {
    await run("UPDATE documents SET status='needs_review', updated_at=?, review_required=1 WHERE id=? AND status <> 'approved'", nowIso(), doc.id);
    await run("UPDATE pipeline_runs SET stage='finalize', updated_at=? WHERE id=?", nowIso(), runRow.id);
  });

  await recordAudit({
    orgId: runRow.org_id,
    actor: { type: "system" },
    action: "document.processed",
    entityType: "document",
    entityId: doc.id,
    metadata: {
      runId: runRow.id,
      versionId: runRow.document_version_id,
      fields: fieldCounts?.total ?? 0,
      evidenceSupported: fieldCounts?.supported ?? 0,
      evidenceMissing: fieldCounts?.unsupported ?? 0,
      openErrors,
      provider: runRow.provider,
      schema: runRow.schema_key,
    },
  });

  return { nextStage: null };
}

export async function executeStage(stage: Stage, runRow: RunRow): Promise<StageResult> {
  switch (stage) {
    case "inspect": return await stageInspect(runRow);
    case "classify": return await stageClassify(runRow);
    case "extract": return await stageExtract(runRow);
    case "validate": return await stageValidate(runRow);
    case "finalize": return await stageFinalize(runRow);
    default: throw new Error(`Unknown stage ${stage}`);
  }
}

export function providerLabel(runRow: RunRow): string {
  return runRow.provider === "heuristic"
    ? "deterministic rules (offline)"
    : `${runRow.provider} (${getProvider(runRow.provider).info.model})`;
}
