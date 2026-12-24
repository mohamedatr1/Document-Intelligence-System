import { all, one, run as sqlRun, withTransaction } from "../db/client";
import type { PageText } from "../documents/layout";
import { newId, nowIso } from "../util";
import { getProvider } from "./providers/registry";
import { heuristicProvider } from "./providers/heuristic";
import type { DocSchema, FieldDef } from "./schemas";
import { fieldLabel, isRequiredPath, zodForSchema } from "./schemas";
import type { ExtractionProposal, FieldProposal, ProviderRuntimeConfig } from "./types";
import { normalizeCurrencyValue, normalizeStringValue, parseAmount, parseDateValue } from "./normalize";
import { associateEvidence, type AssociationResult } from "../evidence/associate";

export type NormalizedField = {
  path: string;
  groupKey: string | null;
  label: string;
  dataType: string;
  rawValue: unknown;
  rawText: string;
  normalizedValue: unknown;
  normalizedText: string | null;
  confidence: number | null;
  method: "rule" | "model";
  validationStatus: "valid" | "invalid" | "warning" | "unvalidated";
  isRequired: boolean;
  association: AssociationResult;
  warnings: string[];
};

export type ExtractionPersistResult = {
  extractionRunId: string;
  status: "succeeded" | "failed" | "abstained";
  fieldCount: number;
  evidenceSupported: number;
  diagnostics: Record<string, unknown>;
};

function groupPath(path: string): { group: string; index: number; key: string } | null {
  const m = /^([a-z_]+)\[(\d+)\]\.([a-zA-Z0-9_]+)$/.exec(path);
  return m ? { group: m[1], index: Number(m[2]), key: m[3] } : null;
}

function groupKeyFor(path: string): string | null {
  const parsed = groupPath(path);
  return parsed ? `${parsed.group}[${parsed.index}]` : null;
}

function defForPath(schema: DocSchema, path: string): FieldDef | undefined {
  const parsed = groupPath(path);
  if (parsed) {
    return schema.fields.find((f) => f.key === parsed.group && f.type === "object_list")?.itemFields?.find((f) => f.key === parsed.key);
  }
  return schema.fields.find((f) => f.key === path);
}

function rawTextOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

type NormalizeOutcome = {
  normalized: unknown;
  text: string | null;
  status: "valid" | "invalid" | "warning";
  warnings: string[];
};

function normalizeFieldValue(def: FieldDef, value: unknown): NormalizeOutcome {
  const warnings: string[] = [];
  if (value === null || value === undefined || value === "") {
    return { normalized: null, text: null, status: "invalid", warnings: ["Value is empty"] };
  }
  switch (def.type) {
    case "number": {
      const parsed = parseAmount(value);
      if (parsed.value === null) {
        return { normalized: null, text: null, status: "invalid", warnings: [parsed.note ?? "Not a number"] };
      }
      if (parsed.ambiguous) warnings.push(parsed.note ?? "Ambiguous numeric format");
      return {
        normalized: parsed.value,
        text: String(parsed.value),
        status: parsed.ambiguous ? "warning" : "valid",
        warnings,
      };
    }
    case "date": {
      const parsed = parseDateValue(value);
      if (parsed.value === null) {
        return {
          normalized: null,
          text: null,
          status: "invalid",
          warnings: [parsed.note ?? "Unparseable date"],
        };
      }
      if (parsed.ambiguous) warnings.push(parsed.note ?? "Ambiguous date");
      return { normalized: parsed.value, text: parsed.value, status: parsed.ambiguous ? "warning" : "valid", warnings };
    }
    case "currency": {
      const parsed = normalizeCurrencyValue(value);
      if (parsed.value === null) {
        return { normalized: null, text: null, status: "invalid", warnings: [parsed.note ?? "Invalid currency"] };
      }
      return { normalized: parsed.value, text: parsed.value, status: parsed.ambiguous ? "warning" : "valid", warnings };
    }
    default: {
      const parsed = normalizeStringValue(value);
      if (parsed.value === null) {
        return { normalized: null, text: null, status: "invalid", warnings: [parsed.note ?? "Invalid text"] };
      }
      return { normalized: parsed.value, text: parsed.value, status: parsed.ambiguous ? "warning" : "valid", warnings };
    }
  }
}

export function buildNormalizedFields(
  schema: DocSchema,
  proposals: FieldProposal[],
  pages: PageText[],
  providerIsModel: boolean,
): { fields: NormalizedField[]; unknownPaths: string[]; structuralIssues: string[]; values: Record<string, unknown> } {
  const fields: NormalizedField[] = [];
  const unknownPaths: string[] = [];
  const structuralIssues: string[] = [];
  const seen = new Set<string>();
  const values: Record<string, unknown> = {};
  const groupedItems: Record<string, Record<number, Record<string, unknown>>> = {};

  for (const proposal of proposals) {
    const def = defForPath(schema, proposal.path);
    if (!def) {
      unknownPaths.push(proposal.path);
      continue;
    }
    if (seen.has(proposal.path)) {
      structuralIssues.push(`Duplicate value supplied for ${proposal.path}`);
      continue;
    }
    seen.add(proposal.path);

    const normalized = normalizeFieldValue(def, proposal.value);
    const association = associateEvidence(pages, proposal, { providerIsModel });
    if (association.status === "unsupported" || association.status === "none") {
      structuralIssues.push(`Evidence missing or unverified for ${proposal.path}`);
    }
    const warnings = [...normalized.warnings, ...association.warnings];
    const status: NormalizedField["validationStatus"] =
      normalized.status === "invalid" ? "invalid" : normalized.status === "warning" ? "warning" : "valid";

    fields.push({
      path: proposal.path,
      groupKey: groupKeyFor(proposal.path),
      label: fieldLabel(schema, proposal.path),
      dataType: def.type,
      rawValue: proposal.value,
      rawText: rawTextOf(proposal.value),
      normalizedValue: normalized.normalized,
      normalizedText: normalized.text,
      confidence: proposal.confidence ?? null,
      method: proposal.evidence?.method ?? (providerIsModel ? "model" : "rule"),
      validationStatus: status,
      isRequired: def.required,
      association,
      warnings,
    });

    if (normalized.normalized !== null) {
      const item = groupPath(proposal.path);
      if (item) {
        groupedItems[item.group] = groupedItems[item.group] ?? {};
        groupedItems[item.group][item.index] = groupedItems[item.group][item.index] ?? {};
        groupedItems[item.group][item.index][item.key] = normalized.normalized;
      } else {
        values[proposal.path] = normalized.normalized;
      }
    }
  }

  for (const [group, byIndex] of Object.entries(groupedItems)) {
    const orderedItems = Object.keys(byIndex)
      .map(Number)
      .sort((a, b) => a - b)
      .map((idx) => byIndex[idx]);
    if (orderedItems.length) values[group] = orderedItems;
  }

  // Defence in depth: re-validate the assembled payload against the declared JSON shape.
  const parsed = zodForSchema(schema).safeParse(values);
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 10)) {
      structuralIssues.push(`${issue.path.join(".") || "document"}: ${issue.message}`);
    }
  }

  return { fields, unknownPaths, structuralIssues, values };
}

export async function runExtraction(params: {
  orgId: string;
  pipelineRunId: string;
  documentId: string;
  documentVersionId: string;
  schema: DocSchema;
  pages: PageText[];
  providerKey: string;
  model: string;
  providerConfig?: ProviderRuntimeConfig;
  promptVersion: string;
  documentType: string;
  classificationConfidence?: number;
  fileName?: string;
  sessionId?: string;
}): Promise<ExtractionPersistResult> {
  const provider = getProvider(params.providerKey);

  // A stage retry after a successful extraction must reuse the committed result.
  // Deleting and recreating fields here would cascade into review decisions and
  // destroy the human audit trail for corrections made in the interim.
  const existingRun = await one<{ id: string; status: ExtractionPersistResult["status"] }>(
    "SELECT id, status FROM extraction_runs WHERE pipeline_run_id = ? AND status IN ('succeeded','abstained') ORDER BY created_at DESC LIMIT 1",
    params.pipelineRunId,
  );
  if (existingRun) {
    const counts = (await one<{ total: number; supported: number | null }>(
      `SELECT COUNT(*) total, SUM(CASE WHEN evidence_status='supported' THEN 1 ELSE 0 END) supported
       FROM extracted_fields WHERE extraction_run_id = ?`,
      existingRun.id,
    ))!;
    return {
      extractionRunId: existingRun.id,
      status: existingRun.status,
      fieldCount: counts.total,
      evidenceSupported: counts.supported ?? 0,
      diagnostics: { reusedExistingExtraction: true, provider: params.providerKey, model: params.model },
    };
  }

  const started = nowIso();
  const t0 = Date.now();
  const recordFailure = async (err: unknown) => {
    const extractionRunId = newId("xrun");
    await sqlRun(
      `INSERT INTO extraction_runs (id, org_id, pipeline_run_id, document_version_id, provider, model, prompt_version, schema_key,
        status, raw_response, diagnostics_json, latency_ms, created_at, error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      extractionRunId, params.orgId, params.pipelineRunId, params.documentVersionId,
      params.providerKey, params.model, params.promptVersion, params.schema.key,
      "failed", null, JSON.stringify({ error: (err as Error).message }), Date.now() - t0, started, (err as Error).message,
    );
  };
  const deterministicFallback = (reason: string): Promise<ExtractionProposal> => heuristicProvider.extract({
    schema: params.schema,
    documentType: params.documentType,
    pages: params.pages,
    fileName: params.fileName,
    classificationConfidence: params.classificationConfidence,
    sessionId: params.sessionId,
  }).then((fallback) => ({
    ...fallback,
    warnings: [...fallback.warnings, reason.slice(0, 260)],
    latencyMs: Date.now() - t0,
  }));

  let proposal: ExtractionProposal;
  let primaryProviderSucceeded = true;
  try {
    proposal = await provider.extract({
      schema: params.schema,
      documentType: params.documentType,
      pages: params.pages,
      fileName: params.fileName,
      classificationConfidence: params.classificationConfidence,
      sessionId: params.sessionId,
      providerConfig: params.providerConfig,
    });
  } catch (err) {
    primaryProviderSucceeded = false;
    if (!provider.info.live) {
      await recordFailure(err);
      throw err;
    }
    // A live provider outage or malformed model response must not lose the document:
    // fall back to the deterministic rule engine and keep the failure reason in warnings.
    try {
      proposal = await deterministicFallback(`Live provider ${provider.info.key} failed (${(err as Error).message.slice(0, 180)}); deterministic fallback used`);
    } catch (fallbackErr) {
      await recordFailure(err);
      throw fallbackErr;
    }
  }

  // Hybrid safety net for live providers: deterministic exact-quote fields are the
  // authoritative values whenever both passes extract the same path. The live model
  // fills fields the rule pass does not cover and supplies free-form/table content.
  if (provider.info.live) {
    try {
      const fallback = await deterministicFallback("Deterministic rule pass merged for evidence verification");
      if (fallback.fields.length) {
        const fallbackByPath = new Map(fallback.fields.map((f) => [f.path, f]));
        const aiPaths = new Set(proposal.fields.map((f) => f.path));
        const merged: FieldProposal[] = proposal.fields.map((field) => {
          const candidate = fallbackByPath.get(field.path);
          if (!candidate) return field;
          const candidateChecked = associateEvidence(params.pages, candidate, { providerIsModel: false });
          if (candidateChecked.status === "supported") return candidate;
          const checked = associateEvidence(params.pages, field, { providerIsModel: true });
          return checked.status === "supported" ? field : candidate;
        });
        for (const field of fallback.fields) {
          if (!aiPaths.has(field.path)) merged.push(field);
        }
        const liveWarnings = proposal.warnings.concat(fallback.warnings);
        proposal = { ...proposal, fields: merged, warnings: [...new Set(liveWarnings)] };
      }
    } catch {
      /* deterministic fallback is best-effort; keep the model proposal */
    }
  }

  // Live models occasionally return only header fields for a tabular invoice.
  // Run one focused line-item pass only after a successful primary model call; a
  // failed provider already used deterministic extraction and must not be mixed with
  // a second, unverified model response.
  const hasObjectList = params.schema.fields.some((f) => f.type === "object_list");
  const hasLineItems = proposal.fields.some((f) => /^line_items\[\d+\]\./.test(f.path));
  let lineItemRetry: Record<string, unknown> | null = null;
  if (provider.info.live && primaryProviderSucceeded && hasObjectList && !hasLineItems) {
    const retryStart = Date.now();
    try {
      const retry = await provider.extract({
        schema: params.schema,
        documentType: params.documentType,
        pages: params.pages,
        fileName: params.fileName,
        classificationConfidence: params.classificationConfidence,
        sessionId: params.sessionId,
        focusLineItems: true,
        providerConfig: params.providerConfig,
      });
      const existingPaths = new Set(proposal.fields.map((f) => f.path));
      const candidates = retry.fields.filter((f) => /^line_items\[\d+\]\./.test(f.path) && !existingPaths.has(f.path));
      const groups = new Map<number, FieldProposal[]>();
      for (const field of candidates) {
        const idx = Number(/^line_items\[(\d+)\]\./.exec(field.path)?.[1]);
        if (!Number.isFinite(idx)) continue;
        const list = groups.get(idx) ?? [];
        list.push(field);
        groups.set(idx, list);
      }
      const extra: FieldProposal[] = [];
      for (const group of groups.values()) {
        const hasDescription = group.some((f) => f.path.endsWith(".description"));
        const allSupported = group.every((f) => associateEvidence(params.pages, f, { providerIsModel: true }).status === "supported");
        if (hasDescription && allSupported) extra.push(...group);
      }
      if (extra.length) {
        proposal = {
          ...proposal,
          fields: [...proposal.fields, ...extra],
          abstained: [...proposal.abstained, ...retry.abstained],
          tokensIn: proposal.tokensIn !== undefined || retry.tokensIn !== undefined ? (proposal.tokensIn ?? 0) + (retry.tokensIn ?? 0) : undefined,
          tokensOut: proposal.tokensOut !== undefined || retry.tokensOut !== undefined ? (proposal.tokensOut ?? 0) + (retry.tokensOut ?? 0) : undefined,
          costUsd: proposal.costUsd !== undefined || retry.costUsd !== undefined ? (proposal.costUsd ?? 0) + (retry.costUsd ?? 0) : undefined,
          latencyMs: proposal.latencyMs + retry.latencyMs,
          rawResponse: `${proposal.rawResponse}\n\n/* focused line-item retry */\n${retry.rawResponse}`,
          warnings: [...proposal.warnings, ...retry.warnings],
        };
      }
      lineItemRetry = { attempted: true, fieldsAdded: extra.length, latencyMs: Date.now() - retryStart };
    } catch (err) {
      lineItemRetry = { attempted: true, fieldsAdded: 0, error: (err as Error).message.slice(0, 200) };
    }
  }

  const providerIsModel = provider.info.live;
  const usableProposals = proposal.fields.filter((field) =>
    associateEvidence(params.pages, field, { providerIsModel }).status !== "unsupported",
  );
  const built = buildNormalizedFields(params.schema, usableProposals, params.pages, providerIsModel);
  // Structurally invalid values and weak/unverified model quotes must never be persisted as
  // extracted data; keep deterministic rule candidates (which are deliberate quoted hints
  // such as inferred currencies) and let the manual review path handle the rest.
  built.fields = built.fields.filter((field) => {
    if (field.validationStatus === "invalid") return false;
    if (field.method === "model" && field.association.status !== "supported") return false;
    return true;
  });
  // Recompute structured values after filtering so parsed_json never carries dropped fields.
  const rebuiltValues: Record<string, unknown> = {};
  const rebuiltGroups: Record<string, Record<number, Record<string, unknown>>> = {};
  for (const field of built.fields) {
    if (field.normalizedValue === null || field.normalizedValue === undefined) continue;
    const m = /^([a-z_]+)\[(\d+)\]\.([a-zA-Z0-9_]+)$/.exec(field.path);
    if (m) {
      rebuiltGroups[m[1]] = rebuiltGroups[m[1]] ?? {};
      rebuiltGroups[m[1]][Number(m[2])] = rebuiltGroups[m[1]][Number(m[2])] ?? {};
      rebuiltGroups[m[1]][Number(m[2])][m[3]] = field.normalizedValue;
    } else {
      rebuiltValues[field.path] = field.normalizedValue;
    }
  }
  for (const [group, byIndex] of Object.entries(rebuiltGroups)) {
    const ordered = Object.keys(byIndex).map(Number).sort((a, b) => a - b).map((idx) => byIndex[idx]);
    if (ordered.length) rebuiltValues[group] = ordered;
  }
  built.values = rebuiltValues;
  // Do not duplicate the supplier as the customer (a common model error on two-column headers).
  const supplierValue = built.values.supplier_name;
  const customerValue = built.values.customer_name;
  if (typeof supplierValue === "string" && typeof customerValue === "string" && supplierValue.trim().toLowerCase() === customerValue.trim().toLowerCase()) {
    delete built.values.customer_name;
    built.fields = built.fields.filter((field) => field.path !== "customer_name");
  }
  // Blank forms and sparse documents keep missing required schema fields visible as empty
  // review items so a human can fill them explicitly instead of guessing a wrong value.
  const missingRequiredFields: string[] = [];
  for (const def of params.schema.fields) {
    if (!def.required || def.type === "object_list") continue;
    if (built.fields.some((f) => f.path === def.key)) continue;
    missingRequiredFields.push(def.key);
    built.fields.push({
      path: def.key,
      groupKey: null,
      label: fieldLabel(params.schema, def.key),
      dataType: def.type,
      rawValue: null,
      rawText: "",
      normalizedValue: null,
      normalizedText: null,
      confidence: null,
      method: "rule",
      validationStatus: "unvalidated",
      isRequired: true,
      association: { status: "none", evidence: null, warnings: [] },
      warnings: ["Required field was not found in the document; enter it manually"],
    });
  }
  const diagnostics = {
    provider: proposal.provider,
    model: proposal.model,
    promptVersion: proposal.promptVersion,
    abstentions: proposal.abstained,
    warnings: proposal.warnings,
    unknownPaths: built.unknownPaths,
    structuralIssues: built.structuralIssues,
    fieldWarnings: built.fields.flatMap((f) => f.warnings.map((w) => `${f.path}: ${w}`)),
    ...(missingRequiredFields.length ? { missingRequiredFields } : {}),
    truncated: params.pages.reduce((sum, page) => sum + page.text.length, 0) > 60_000,
    pageCount: params.pages.length,
    inputHash: `${params.providerKey}:${params.model}:${params.schema.key}`,
    ...(lineItemRetry ? { lineItemRetry } : {}),
  };
  const status: ExtractionPersistResult["status"] = proposal.fields.length === 0 && missingRequiredFields.length === 0 ? "abstained" : "succeeded";
  const extractionRunId = newId("xrun");
  const createdAt = nowIso();

  await withTransaction(async () => {
    // Re-running a stage must replace its own outputs, never duplicate them.
    const existing = await all<{ id: string }>("SELECT id FROM extraction_runs WHERE pipeline_run_id = ?", params.pipelineRunId);
    for (const row of existing) {
      await sqlRun("DELETE FROM extracted_fields WHERE extraction_run_id = ?", row.id);
      await sqlRun("DELETE FROM extraction_runs WHERE id = ?", row.id);
    }

    await sqlRun(
      `INSERT INTO extraction_runs (id, org_id, pipeline_run_id, document_version_id, provider, model, prompt_version, schema_key,
        status, raw_response, parsed_json, diagnostics_json, tokens_in, tokens_out, cost_usd, latency_ms, created_at, error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      extractionRunId, params.orgId, params.pipelineRunId, params.documentVersionId,
      proposal.provider, proposal.model, proposal.promptVersion, params.schema.key,
      status,
      proposal.rawResponse,
      JSON.stringify({ values: built.values, raw: Object.fromEntries(built.fields.map((f) => [f.path, f.rawValue])) }),
      JSON.stringify(diagnostics),
      proposal.tokensIn ?? null,
      proposal.tokensOut ?? null,
      proposal.costUsd ?? null,
      proposal.latencyMs ?? Date.now() - t0,
      createdAt,
      null,
    );

    for (const field of built.fields) {
      const fieldId = newId("fld");
      const now = nowIso();
      const evidenceStatus = field.association.status;
      const needsReview = field.validationStatus !== "valid" || evidenceStatus !== "supported";
      await sqlRun(
        `INSERT INTO extracted_fields (id, org_id, document_id, document_version_id, pipeline_run_id, extraction_run_id, group_key,
          field_path, label, data_type, value_text, value_json, normalized_text, normalized_json, confidence, method,
          evidence_status, validation_status, status, is_required, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        fieldId, params.orgId, params.documentId, params.documentVersionId, params.pipelineRunId, extractionRunId,
        field.groupKey, field.path, field.label, field.dataType,
        field.rawText || null,
        JSON.stringify(field.rawValue),
        field.normalizedText,
        JSON.stringify(field.normalizedValue),
        field.confidence, field.method, evidenceStatus, field.validationStatus,
        needsReview ? "needs_review" : "extracted",
        field.isRequired ? 1 : 0,
        now, now,
      );

      if (field.association.evidence) {
        const ev = field.association.evidence;
        await sqlRun(
          `INSERT INTO field_evidence (id, org_id, field_id, document_version_id, page_no, snippet, bbox_json, char_start, char_end,
            source_kind, method, confidence, verified, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          newId("evd"), params.orgId, fieldId, params.documentVersionId, ev.pageNo,
          ev.snippet, ev.bbox ? JSON.stringify(ev.bbox) : null, null, null,
          ev.sourceKind, field.method, ev.confidence, ev.verified ? 1 : 0, nowIso(),
        );
      }
    }
  });

  const evidenceSupported = built.fields.filter((f) => f.association.status === "supported").length;
  return {
    extractionRunId,
    status,
    fieldCount: built.fields.length,
    evidenceSupported,
    diagnostics,
  };
}

export function fieldValueForDisplay(normalizedValue: unknown, dataType: string): string {
  if (normalizedValue === null || normalizedValue === undefined) return "—";
  if (dataType === "number" && typeof normalizedValue === "number") {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(normalizedValue);
  }
  return String(normalizedValue);
}
