import { all, one } from "../db/client";
import { config, providerStatus } from "../config";
import { safeJsonParse } from "../util";
import type { NormalizedBox } from "../documents/layout";

export type DocumentRow = {
  id: string;
  org_id: string;
  title: string;
  original_filename: string;
  status: string;
  category: string | null;
  category_confidence: number | null;
  current_version_id: string | null;
  duplicate_of_document_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  notes: string | null;
  approved_at: string | null;
  approved_by: string | null;
  review_required: number;
};

export type VersionRow = {
  id: string;
  document_id: string;
  org_id: string;
  version_no: number;
  blob_id: string;
  sha256: string;
  mime: string;
  size: number;
  page_count: number | null;
  text_source: string | null;
  source: string;
  upload_note: string | null;
  created_by: string;
  created_at: string;
};

export type PageRowView = {
  id: string;
  page_no: number;
  width: number;
  height: number;
  text_source: string;
  text: string;
  char_count: number;
  ocr_confidence: number | null;
  image_blob_id: string | null;
  table_json: string | null;
};

export type FieldRow = {
  id: string;
  group_key: string | null;
  field_path: string;
  label: string;
  data_type: string;
  value_text: string | null;
  value_json: string | null;
  normalized_text: string | null;
  normalized_json: string | null;
  confidence: number | null;
  method: string;
  evidence_status: "supported" | "weak" | "unsupported" | "none";
  validation_status: "valid" | "invalid" | "warning" | "unvalidated";
  status: "extracted" | "needs_review" | "approved" | "rejected" | "abstained" | "superseded";
  is_required: number;
  created_at: string;
  updated_at: string;
};

export type EvidenceRow = {
  id: string;
  field_id: string;
  page_no: number | null;
  snippet: string;
  bbox_json: string | null;
  char_start: number | null;
  char_end: number | null;
  source_kind: string;
  method: string;
  confidence: number | null;
  verified: number;
};

export type DecisionRow = {
  id: string;
  field_id: string | null;
  reviewer_id: string;
  reviewer_name?: string;
  action: string;
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  created_at: string;
};

export type ValidationRow = {
  id: string;
  rule_code: string;
  severity: "error" | "warning" | "info";
  field_path: string | null;
  message: string;
  passed: number;
  details_json: string | null;
  created_at: string;
};

export type ResolvedField = FieldRow & {
  currentValue: unknown;
  currentText: string;
  corrected: boolean;
  correctionReason: string | null;
  correctionAt: string | null;
  correctedBy: string | null;
  evidence: EvidenceRow[];
  bbox: NormalizedBox | null;
  validations: ValidationRow[];
};

export type RunView = {
  id: string;
  status: string;
  stage: string | null;
  provider: string;
  extractor_version: string;
  schema_key: string | null;
  classification_json: string | null;
  requested_category: string | null;
  attempt_of_run_id: string | null;
  triggered_by: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  created_at: string;
};

export async function listDocuments(orgId: string, filters: { status?: string; q?: string; category?: string; limit?: number; offset?: number } = {}) {
  const where: string[] = ["d.org_id = ?", "d.deleted_at IS NULL"];
  const params: unknown[] = [orgId];
  if (filters.status && filters.status !== "all") {
    where.push("d.status = ?");
    params.push(filters.status);
  }
  if (filters.category && filters.category !== "all") {
    where.push("d.category = ?");
    params.push(filters.category);
  }
  if (filters.q) {
    where.push("(d.title ILIKE ? OR d.original_filename ILIKE ? OR EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = d.id AND v.sha256 = ?))");
    params.push(`%${filters.q}%`, `%${filters.q}%`, filters.q);
  }
  const limit = Math.min(filters.limit ?? 50, 200);
  const offset = filters.offset ?? 0;
  const rows = await all<DocumentRow & { page_count: number | null; open_errors: number; fields_total: number }>(
    `SELECT d.*, 
       (SELECT v.page_count FROM document_versions v WHERE v.id = d.current_version_id) page_count,
       (SELECT COUNT(*) FROM validation_results vr WHERE vr.document_id = d.id AND vr.passed = 0 AND vr.severity = 'error'
          AND vr.pipeline_run_id = (SELECT pr.id FROM pipeline_runs pr WHERE pr.document_id = d.id ORDER BY pr.created_at DESC LIMIT 1)) open_errors,
       (SELECT COUNT(*) FROM extracted_fields f WHERE f.document_id = d.id
          AND f.pipeline_run_id = (SELECT pr.id FROM pipeline_runs pr WHERE pr.document_id = d.id ORDER BY pr.created_at DESC LIMIT 1)) fields_total
     FROM documents d WHERE ${where.join(" AND ")}
     ORDER BY d.created_at DESC LIMIT ? OFFSET ?`,
    ...params, limit, offset,
  );
  const total = (await one<{ c: number }>(`SELECT COUNT(*) c FROM documents d WHERE ${where.join(" AND ")}`, ...params))?.c ?? 0;
  return { rows, total };
}

export async function getDocumentRow(orgId: string, docId: string): Promise<DocumentRow | undefined> {
  return one<DocumentRow>("SELECT * FROM documents WHERE id = ? AND org_id = ?", docId, orgId);
}

export async function listVersions(orgId: string, docId: string): Promise<VersionRow[]> {
  return all<VersionRow>("SELECT * FROM document_versions WHERE document_id = ? AND org_id = ? ORDER BY version_no DESC", docId, orgId);
}

export async function listPages(versionId: string): Promise<PageRowView[]> {
  return all<PageRowView>(
    "SELECT id, page_no, width, height, text_source, text, char_count, ocr_confidence, image_blob_id, table_json FROM pages WHERE document_version_id = ? ORDER BY page_no",
    versionId,
  );
}

export async function listRuns(orgId: string, docId: string): Promise<RunView[]> {
  return all<RunView>(
    "SELECT id, status, stage, provider, extractor_version, schema_key, classification_json, requested_category, attempt_of_run_id, triggered_by, started_at, finished_at, error, created_at FROM pipeline_runs WHERE document_id = ? AND org_id = ? ORDER BY created_at DESC",
    docId, orgId,
  );
}

export async function latestRun(orgId: string, docId: string): Promise<RunView | undefined> {
  return one<RunView>(
    "SELECT id, status, stage, provider, extractor_version, schema_key, classification_json, requested_category, attempt_of_run_id, triggered_by, started_at, finished_at, error, created_at FROM pipeline_runs WHERE document_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 1",
    docId, orgId,
  );
}

export async function listFields(runId: string): Promise<FieldRow[]> {
  return all<FieldRow>(
    `SELECT id, group_key, field_path, label, data_type, value_text, value_json, normalized_text, normalized_json,
            confidence, method, evidence_status, validation_status, status, is_required, created_at, updated_at
     FROM extracted_fields WHERE pipeline_run_id = ? ORDER BY COALESCE(group_key,''), field_path`,
    runId,
  );
}

export async function listEvidence(fieldIds: string[]): Promise<Map<string, EvidenceRow[]>> {
  if (!fieldIds.length) return new Map();
  const placeholders = fieldIds.map(() => "?").join(",");
  const rows = await all<EvidenceRow>(
    `SELECT id, field_id, page_no, snippet, bbox_json, char_start, char_end, source_kind, method, confidence, verified
     FROM field_evidence WHERE field_id IN (${placeholders}) ORDER BY page_no`,
    ...fieldIds,
  );
  const map = new Map<string, EvidenceRow[]>();
  for (const row of rows) {
    const list = map.get(row.field_id) ?? [];
    list.push(row);
    map.set(row.field_id, list);
  }
  return map;
}

export async function listDecisions(orgId: string, versionId: string): Promise<DecisionRow[]> {
  return all<DecisionRow>(
    `SELECT r.id, r.field_id, r.reviewer_id, u.name AS reviewer_name, r.action, r.old_value, r.new_value, r.reason, r.created_at
     FROM review_decisions r LEFT JOIN users u ON u.id = r.reviewer_id
     WHERE r.org_id = ? AND r.document_version_id = ? ORDER BY r.created_at DESC`,
    orgId, versionId,
  );
}

export async function latestCorrections(versionId: string): Promise<Map<string, DecisionRow>> {
  const rows = await all<DecisionRow>(
    `SELECT r.id, r.field_id, r.reviewer_id, u.name AS reviewer_name, r.action, r.old_value, r.new_value, r.reason, r.created_at
     FROM review_decisions r LEFT JOIN users u ON u.id = r.reviewer_id
     WHERE r.document_version_id = ? AND r.action = 'correct_field' ORDER BY r.created_at ASC`,
    versionId,
  );
  const map = new Map<string, DecisionRow>();
  for (const row of rows) if (row.field_id) map.set(row.field_id, row);
  return map;
}

export async function listValidations(runId: string): Promise<ValidationRow[]> {
  return all<ValidationRow>(
    "SELECT id, rule_code, severity, field_path, message, passed, details_json, created_at FROM validation_results WHERE pipeline_run_id = ? ORDER BY severity DESC, rule_code",
    runId,
  );
}

function decodeValue(json: string | null, fallbackText: string | null): unknown {
  const parsed = safeJsonParse<unknown>(json, undefined as unknown);
  if (parsed === undefined || parsed === null) return fallbackText;
  return parsed;
}

/** Resolve the reviewed value: the original extraction stays immutable; corrections live in review_decisions. */
export function resolveFields(fields: FieldRow[], evidenceMap: Map<string, EvidenceRow[]>, corrections: Map<string, DecisionRow>, validations: ValidationRow[]): ResolvedField[] {
  return fields.map((f) => {
    const correction = corrections.get(f.id);
    const originalValue = decodeValue(f.normalized_json, f.normalized_text);
    const currentValue = correction ? safeJsonParse<unknown>(correction.new_value, null) : originalValue;
    const evidence = evidenceMap.get(f.id) ?? [];
    const bbox = evidence.length ? safeJsonParse<NormalizedBox | null>(evidence[0].bbox_json, null) : null;
    const currentText = currentValue === null || currentValue === undefined
      ? "—"
      : typeof currentValue === "number" && f.data_type === "number"
        ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(currentValue)
        : String(currentValue);
    return {
      ...f,
      currentValue,
      currentText,
      corrected: Boolean(correction),
      correctionReason: correction?.reason ?? null,
      correctionAt: correction?.created_at ?? null,
      correctedBy: correction?.reviewer_name ?? null,
      evidence,
      bbox,
      validations: validations.filter((v) => v.field_path === f.field_path && v.passed === 0),
    };
  });
}

export async function getDocumentDetail(orgId: string, docId: string) {
  const doc = await getDocumentRow(orgId, docId);
  if (!doc) return null;
  const versions = await listVersions(orgId, docId);
  const currentVersion = versions.find((v) => v.id === doc.current_version_id) ?? versions[0] ?? null;
  const runs = await listRuns(orgId, docId);
  const run = runs[0] ?? null;
  const pages = currentVersion ? await listPages(currentVersion.id) : [];
  const fields = run ? await listFields(run.id) : [];
  const evidenceMap = await listEvidence(fields.map((f) => f.id));
  const decisions = currentVersion ? await listDecisions(orgId, currentVersion.id) : [];
  const corrections = currentVersion ? await latestCorrections(currentVersion.id) : new Map();
  const validations = run ? await listValidations(run.id) : [];
  const resolved = resolveFields(fields, evidenceMap, corrections, validations);
  const approvals = await all<{ id: string; approved_by: string; approved_at: string; note: string | null; snapshot_hash: string; revoked_at: string | null }>(
    "SELECT id, approved_by, approved_at, note, snapshot_hash, revoked_at FROM approvals WHERE document_version_id = ? ORDER BY approved_at DESC",
    currentVersion?.id ?? "",
  );
  const audit = await all<{ id: string; action: string; actor_type: string; actor_id: string | null; metadata_json: string | null; created_at: string }>(
    "SELECT id, action, actor_type, actor_id, metadata_json, created_at FROM audit_events WHERE entity_id = ? OR (entity_type = 'document' AND entity_id = ?) ORDER BY created_at DESC LIMIT 40",
    docId, docId,
  );
  return { doc, versions, currentVersion, runs, run, pages, fields: resolved, decisions, validations, approvals, audit, provider: providerStatus() };
}

export async function fieldById(orgId: string, fieldId: string) {
  return one<FieldRow & { document_id: string; document_version_id: string; pipeline_run_id: string }>(
    `SELECT id, group_key, field_path, label, data_type, value_text, value_json, normalized_text, normalized_json,
            confidence, method, evidence_status, validation_status, status, is_required, created_at, updated_at,
            document_id, document_version_id, pipeline_run_id
     FROM extracted_fields WHERE id = ? AND org_id = ?`,
    fieldId, orgId,
  );
}

export async function listQueue(orgId: string, status?: string) {
  const where = ["j.org_id = ?"];
  const params: unknown[] = [orgId];
  if (status && status !== "all") {
    where.push("j.status = ?");
    params.push(status);
  }
  return all<{
    id: string; stage: string; status: string; attempts: number; max_attempts: number; last_error: string | null;
    created_at: string; started_at: string | null; finished_at: string | null; duration_ms: number | null;
    pipeline_run_id: string; document_id: string; document_title: string; provider: string;
  }>(
    `SELECT j.id, j.stage, j.status, j.attempts, j.max_attempts, j.last_error, j.created_at, j.started_at, j.finished_at, j.duration_ms,
            j.pipeline_run_id, d.id AS document_id, d.title AS document_title, r.provider
     FROM jobs j
     JOIN pipeline_runs r ON r.id = j.pipeline_run_id
     JOIN documents d ON d.id = r.document_id
     WHERE ${where.join(" AND ")}
     ORDER BY CASE j.status WHEN 'leased' THEN 0 WHEN 'pending' THEN 1 WHEN 'dead' THEN 2 WHEN 'failed' THEN 3 ELSE 4 END, j.created_at DESC
     LIMIT 200`,
    ...params,
  );
}

export async function listAudit(orgId: string, filters: { action?: string; entityId?: string; limit?: number } = {}) {
  const where = ["a.org_id = ?"];
  const params: unknown[] = [orgId];
  if (filters.action && filters.action !== "all") {
    where.push("a.action ILIKE ?");
    params.push(`${filters.action}%`);
  }
  if (filters.entityId) {
    where.push("a.entity_id = ?");
    params.push(filters.entityId);
  }
  return all<{
    id: string; action: string; actor_type: string; actor_id: string | null; actor_name: string | null;
    entity_type: string; entity_id: string; metadata_json: string | null; created_at: string;
  }>(
    `SELECT a.id, a.action, a.actor_type, a.actor_id, u.name AS actor_name, a.entity_type, a.entity_id, a.metadata_json, a.created_at
     FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id
     WHERE ${where.join(" AND ")}
     ORDER BY a.created_at DESC LIMIT ?`,
    ...params, Math.min(filters.limit ?? 100, 500),
  );
}

export async function listDocJobs(orgId: string, docId: string) {
  return all<{
    id: string; stage: string; status: string; attempts: number; max_attempts: number; last_error: string | null;
    created_at: string; started_at: string | null; finished_at: string | null; duration_ms: number | null;
    pipeline_run_id: string; worker_id: string | null;
  }>(
    `SELECT j.id, j.stage, j.status, j.attempts, j.max_attempts, j.last_error, j.created_at, j.started_at, j.finished_at, j.duration_ms,
            j.pipeline_run_id, j.worker_id
     FROM jobs j JOIN pipeline_runs r ON r.id = j.pipeline_run_id
     WHERE r.document_id = ? AND j.org_id = ? ORDER BY j.created_at DESC LIMIT 100`,
    docId, orgId,
  );
}

export async function listJobAttempts(jobId: string) {
  return all<{ attempt_no: number; status: string; error: string | null; started_at: string; finished_at: string | null; duration_ms: number | null; worker_id: string }>(
    "SELECT attempt_no, status, error, started_at, finished_at, duration_ms, worker_id FROM job_attempts WHERE job_id = ? ORDER BY attempt_no",
    jobId,
  );
}

export type JobAttemptRow = {
  job_id: string;
  attempt_no: number;
  status: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  worker_id: string;
};

export async function listJobAttemptsForJobs(jobIds: string[]): Promise<Map<string, JobAttemptRow[]>> {
  const map = new Map<string, JobAttemptRow[]>();
  if (!jobIds.length) return map;
  const placeholders = jobIds.map(() => "?").join(",");
  const rows = await all<JobAttemptRow>(
    `SELECT job_id, attempt_no, status, error, started_at, finished_at, duration_ms, worker_id
     FROM job_attempts WHERE job_id IN (${placeholders}) ORDER BY job_id, attempt_no`,
    ...jobIds,
  );
  for (const row of rows) {
    const existing = map.get(row.job_id) ?? [];
    existing.push(row);
    map.set(row.job_id, existing);
  }
  return map;
}

export async function listWorkers(requestingOrgId?: string) {
  const rows = await all<{
    id: string; hostname: string; pid: number; mode: string; status: string; current_job_id: string | null;
    started_at: string; last_heartbeat_at: string; jobs_completed: number; jobs_failed: number;
  }>(
    "SELECT id, hostname, pid, mode, status, current_job_id, started_at, last_heartbeat_at, jobs_completed, jobs_failed FROM workers ORDER BY last_heartbeat_at DESC LIMIT 10",
  );
  const now = Date.now();
  const scoped: typeof rows = [];
  for (const worker of rows) {
    if (!requestingOrgId || !worker.current_job_id) {
      scoped.push(worker);
    } else {
      const job = await one<{ org_id: string }>("SELECT org_id FROM jobs WHERE id = ?", worker.current_job_id);
      if (job?.org_id === requestingOrgId) scoped.push(worker);
    }
  }
  return scoped
    .filter((w) => now - new Date(w.last_heartbeat_at).getTime() < 7 * 24 * 3600 * 1000)
    .map((w) => ({
      ...w,
      status: w.status !== "stopped" && now - new Date(w.last_heartbeat_at).getTime() > 90_000 ? "stopped" : w.status,
    }));
}

export async function orgSettings(orgId: string): Promise<Record<string, unknown>> {
  const rows = await all<{ key: string; value_json: string }>("SELECT key, value_json FROM org_settings WHERE org_id = ?", orgId);
  return Object.fromEntries(rows.map((r) => [r.key, safeJsonParse<unknown>(r.value_json, null)]));
}

export async function listApiKeys(orgId: string) {
  return all<{ id: string; name: string; prefix: string; scopes: string | null; expires_at: string | null; created_at: string; last_used_at: string | null; revoked_at: string | null }>(
    "SELECT id, name, prefix, scopes, expires_at, created_at, last_used_at, revoked_at FROM api_keys WHERE org_id = ? ORDER BY created_at DESC",
    orgId,
  );
}

export async function listCategories(orgId: string) {
  return all<{ id: string; key: string; label: string; schema_key: string | null; is_active: number }>(
    "SELECT id, key, label, schema_key, is_active FROM document_categories WHERE (org_id = ? OR org_id IS NULL) AND is_active = 1 ORDER BY label",
    orgId,
  );
}

export async function listSchemas() {
  return all<{ key: string; version: number; document_type: string; label: string; json_schema: string; field_defs: string }>(
    "SELECT key, version, document_type, label, json_schema, field_defs FROM extraction_schemas WHERE is_active = 1 ORDER BY label",
  );
}

export function storageInfo() {
  return {
    dataDir: config.dataDir,
    maxUploadMb: config.maxUploadBytes / 1024 / 1024,
    maxPdfPages: config.maxPdfPages,
    ocrLanguages: process.env.DOC_INTEL_OCR_LANGS ?? "eng+fra+ara",
  };
}
