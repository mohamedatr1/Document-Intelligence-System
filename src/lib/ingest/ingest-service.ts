import { config } from "../config";
import { resolveDefaultProviderKey } from "../extraction/ai-settings";
import { all, one, run, withTransaction } from "../db/client";
import { errors } from "../errors";
import { recordAudit } from "../observability/audit";
import { log } from "../observability/logging";
import { recordMetric } from "../observability/metrics";
import { putBlob, releaseBlob } from "../storage/blob-store";
import { newId, nowIso, safeJsonParse, sha256Hex } from "../util";
import { validateUpload, type ValidatedFile } from "./file-validation";
import { enqueuePipelineRun } from "../pipeline/queue";
import { publishJob } from "../pipeline/queue-transport";
import { assertIngestQuota, lockOrgQuota } from "../org-quotas";

export type IngestResult = {
  documentId: string;
  versionId: string;
  pipelineRunId: string | null;
  duplicate: boolean;
  duplicateOfDocumentId: string | null;
  status: string;
  versionNo: number;
  reusedIdempotencyKey: boolean;
};

export type IngestInput = {
  orgId: string;
  actorId: string;
  actorType: "user" | "api_key";
  fileName: string;
  declaredMime: string;
  bytes: Buffer;
  source: "upload" | "api" | "batch";
  newVersionOf?: string | null;
  note?: string | null;
  idempotencyKey?: string | null;
  ip?: string | null;
  /** Freeze a specific extraction provider on the run (defaults to the active provider). */
  providerKey?: string | null;
  /** Optional reviewer-selected category override applied on the first pipeline run. */
  requestedCategory?: string | null;
};

function titleFromName(name: string): string {
  const base = name.replace(/\.[a-z0-9]{1,8}$/i, "").replace(/[_]+/g, " ").trim();
  return (base || "Untitled document").slice(0, 120);
}

async function idempotentResponse(orgId: string, key: string, requestHash: string): Promise<IngestResult | null> {
  const row = await one<{ response_json: string | null; request_hash: string | null }>(
    "SELECT response_json, request_hash FROM idempotency_keys WHERE org_id = ? AND scope = 'ingest' AND key = ?",
    orgId, key,
  );
  if (!row) return null;
  if (row.request_hash && row.request_hash !== requestHash) {
    throw errors.conflict("This idempotency key was already used with a different payload");
  }
  const parsed = safeJsonParse<IngestResult | null>(row.response_json, null);
  return parsed ? { ...parsed, reusedIdempotencyKey: true } : null;
}

type IdempotencyContext = {
  key: string;
  requestHash: string;
};

function idempotencyContext(input: IngestInput): IdempotencyContext | null {
  if (!input.idempotencyKey) return null;
  const contentHash = sha256Hex(input.bytes);
  return {
    // Per-file derivation makes one batch header safe for several files, including retries.
    key: `${input.idempotencyKey}:${contentHash}`,
    requestHash: `${contentHash}:${input.bytes.length}:${input.newVersionOf ?? ""}:${input.source}`,
  };
}

async function reserveIdempotency(orgId: string, context: IdempotencyContext): Promise<void> {
  const res = await run(
    `INSERT INTO idempotency_keys (id, org_id, scope, key, request_hash, response_json, created_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT (org_id, scope, key) DO NOTHING`,
    newId("key"), orgId, "ingest", context.key, context.requestHash, null, nowIso(),
  );
  if (!res.changes) throw errors.conflict("An identical ingest request is already in progress");
}

async function completeIdempotency(orgId: string, context: IdempotencyContext, result: IngestResult): Promise<void> {
  await run(
    "UPDATE idempotency_keys SET response_json=? WHERE org_id=? AND scope='ingest' AND key=?",
    JSON.stringify(result), orgId, context.key,
  );
}

async function saveIdempotency(orgId: string, context: IdempotencyContext, result: IngestResult): Promise<IngestResult> {
  return withTransaction(async () => {
    const existing = await idempotentResponse(orgId, context.key, context.requestHash);
    if (existing) return existing;
    await reserveIdempotency(orgId, context);
    await completeIdempotency(orgId, context, result);
    return result;
  });
}

export async function ingestDocument(input: IngestInput): Promise<IngestResult> {
  const defaultProviderKey = input.providerKey ?? await resolveDefaultProviderKey(input.orgId);
  const idempotency = idempotencyContext(input);
  if (idempotency) {
    const cached = await idempotentResponse(input.orgId, idempotency.key, idempotency.requestHash);
    if (cached) return cached;
  }

  const pending = (await one<{ c: number }>(
    "SELECT COUNT(*) c FROM documents WHERE org_id = ? AND status = 'processing' AND deleted_at IS NULL",
    input.orgId,
  ))?.c ?? 0;
  if (pending >= config.security.maxPerOrgPendingDocs) {
    throw errors.rateLimited("Too many documents are currently processing for this organisation; retry shortly");
  }

  const file: ValidatedFile = await validateUpload({
    bytes: input.bytes,
    declaredMime: input.declaredMime,
    declaredName: input.fileName,
  });

  if (input.newVersionOf) {
    return ingestNewVersion(input, file, idempotency);
  }

  const existing = await one<{ document_id: string; document_title: string; version_no: number; status: string }>(
    `SELECT v.document_id, d.title AS document_title, v.version_no, d.status
     FROM document_versions v JOIN documents d ON d.id = v.document_id
     WHERE v.org_id = ? AND v.sha256 = ? AND d.deleted_at IS NULL
     ORDER BY v.created_at DESC LIMIT 1`,
    input.orgId, file.sha256,
  );

  if (existing) {
    await recordAudit({
      orgId: input.orgId,
      actor: { type: input.actorType, id: input.actorId },
      action: "document.duplicate_detected",
      entityType: "document",
      entityId: existing.document_id,
      metadata: { sha256: file.sha256, fileName: file.safeName, existingVersion: existing.version_no },
      ip: input.ip,
    });
    await recordMetric(input.orgId, "ingest.duplicate", 1);
    const result: IngestResult = {
      documentId: existing.document_id,
      versionId: (await one<{ id: string }>(
        "SELECT id FROM document_versions WHERE document_id = ? ORDER BY version_no DESC LIMIT 1",
        existing.document_id,
      ))!.id,
      pipelineRunId: null,
      duplicate: true,
      duplicateOfDocumentId: existing.document_id,
      status: existing.status,
      versionNo: existing.version_no,
      reusedIdempotencyKey: false,
    };
    if (idempotency) return await saveIdempotency(input.orgId, idempotency, result);
    return result;
  }

  await assertIngestQuota(input.orgId, file.size, true);
  const blob = await putBlob(file.bytes, file.mime, "original");
  const documentId = newId("doc");
  const versionId = newId("dvr");
  const now = nowIso();
  const title = titleFromName(file.safeName);

  let result: IngestResult;
  try {
    result = await withTransaction(async () => {
      await lockOrgQuota(input.orgId);
      await assertIngestQuota(input.orgId, file.size, true);
      if (idempotency) {
        const cached = await idempotentResponse(input.orgId, idempotency.key, idempotency.requestHash);
        if (cached) return cached;
        await reserveIdempotency(input.orgId, idempotency);
      }
      await run(
        `INSERT INTO documents (id, org_id, title, original_filename, status, category, category_confidence, current_version_id,
          created_by, created_at, updated_at, notes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        documentId, input.orgId, title, file.safeName, "processing", null, null, versionId,
        input.actorId, now, now, input.note ?? null,
      );
      await run(
        `INSERT INTO document_versions (id, document_id, org_id, version_no, blob_id, sha256, mime, size, page_count, source, upload_note, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        versionId, documentId, input.orgId, 1, blob.id, file.sha256, file.mime, file.size, file.pageCount,
        input.source, input.note ?? null, input.actorId, now,
      );
      const queued = await enqueuePipelineRun({
        orgId: input.orgId,
        documentId,
        documentVersionId: versionId,
        triggeredBy: `${input.actorType}:${input.actorId}`,
        providerKey: defaultProviderKey,
        requestedCategory: input.requestedCategory ?? null,
      });
      const created: IngestResult = {
        documentId,
        versionId,
        pipelineRunId: queued.runId,
        duplicate: false,
        duplicateOfDocumentId: null,
        status: "processing",
        versionNo: 1,
        reusedIdempotencyKey: false,
      };
      if (idempotency) await completeIdempotency(input.orgId, idempotency, created);
      return created;
    });
  } catch (err) {
    await releaseBlob(blob.id);
    throw err;
  }

  if (result.reusedIdempotencyKey) {
    await releaseBlob(blob.id);
    return result;
  }

  if (result.pipelineRunId) {
    const firstJob = await one<{ id: string }>("SELECT id FROM jobs WHERE pipeline_run_id = ? AND stage = 'inspect' LIMIT 1", result.pipelineRunId);
    if (firstJob) await publishJob(firstJob.id, { idempotencyKey: firstJob.id });
  }

  await recordAudit({
    orgId: input.orgId,
    actor: { type: input.actorType, id: input.actorId },
    action: "document.ingested",
    entityType: "document",
    entityId: documentId,
    metadata: {
      sha256: file.sha256,
      size: file.size,
      mime: file.mime,
      pages: file.pageCount,
      securityFlags: file.securityFlags,
      warnings: file.warnings,
      pipelineRunId: result.pipelineRunId,
      requestedCategory: input.requestedCategory ?? null,
    },
    ip: input.ip,
  });
  await recordMetric(input.orgId, "ingest.accepted", 1, "document", { mime: file.mime, kind: file.kind });
  log.info("ingest.accepted", { orgId: input.orgId, documentId, versionId, mime: file.mime, pages: file.pageCount, runId: result.pipelineRunId });

  return result;
}

async function ingestNewVersion(input: IngestInput, file: ValidatedFile, idempotency: IdempotencyContext | null): Promise<IngestResult> {
  const doc = await one<{ id: string; title: string; org_id: string; current_version_id: string | null; status: string; deleted_at: string | null }>(
    "SELECT id, title, org_id, current_version_id, status, deleted_at FROM documents WHERE id = ? AND org_id = ?",
    input.newVersionOf!, input.orgId,
  );
  if (!doc) throw errors.notFound("Document not found in this organisation");
  if (doc.deleted_at) throw errors.conflict("Cannot add a version to a deleted document");

  const current = doc.current_version_id
    ? await one<{ sha256: string; version_no: number }>("SELECT sha256, version_no FROM document_versions WHERE id = ?", doc.current_version_id)
    : undefined;
  if (current && current.sha256 === file.sha256) {
    throw errors.conflict("The uploaded file is identical to the current version; a new version was not created");
  }
  const maxVersion = (await one<{ v: number | null }>("SELECT MAX(version_no) v FROM document_versions WHERE document_id = ?", doc.id))?.v ?? 0;
  const defaultProviderKey = input.providerKey ?? await resolveDefaultProviderKey(input.orgId);

  // New version of an approved document requires review again; never inherit approval.
  await assertIngestQuota(input.orgId, file.size, false);
  const blob = await putBlob(file.bytes, file.mime, "original");
  const versionId = newId("dvr");
  const now = nowIso();

  let result: IngestResult;
  try {
    result = await withTransaction(async () => {
      await lockOrgQuota(input.orgId);
      await assertIngestQuota(input.orgId, file.size, false);
      if (idempotency) {
        const cached = await idempotentResponse(input.orgId, idempotency.key, idempotency.requestHash);
        if (cached) return cached;
        await reserveIdempotency(input.orgId, idempotency);
      }
      await run(
        `INSERT INTO document_versions (id, document_id, org_id, version_no, blob_id, sha256, mime, size, page_count, source, upload_note, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        versionId, doc.id, input.orgId, maxVersion + 1, blob.id, file.sha256, file.mime, file.size, file.pageCount,
        input.source, input.note ?? null, input.actorId, now,
      );
      await run(
        "UPDATE approvals SET revoked_at=?, revoked_by=? WHERE document_id=? AND revoked_at IS NULL",
        now, input.actorId, doc.id,
      );
      await run(
        `UPDATE documents SET current_version_id = ?, status = 'processing', approved_at = NULL, approved_by = NULL, updated_at = ? WHERE id = ?`,
        versionId, now, doc.id,
      );
      const queued = await enqueuePipelineRun({
        orgId: input.orgId,
        documentId: doc.id,
        documentVersionId: versionId,
        triggeredBy: `${input.actorType}:${input.actorId}`,
        providerKey: defaultProviderKey,
        requestedCategory: input.requestedCategory ?? null,
      });
      const created: IngestResult = {
        documentId: doc.id,
        versionId,
        pipelineRunId: queued.runId,
        duplicate: false,
        duplicateOfDocumentId: null,
        status: "processing",
        versionNo: maxVersion + 1,
        reusedIdempotencyKey: false,
      };
      if (idempotency) await completeIdempotency(input.orgId, idempotency, created);
      return created;
    });
  } catch (err) {
    await releaseBlob(blob.id);
    throw err;
  }

  if (result.reusedIdempotencyKey) {
    await releaseBlob(blob.id);
    return result;
  }

  if (result.pipelineRunId) {
    const firstJob = await one<{ id: string }>("SELECT id FROM jobs WHERE pipeline_run_id = ? AND stage = 'inspect' LIMIT 1", result.pipelineRunId);
    if (firstJob) await publishJob(firstJob.id, { idempotencyKey: firstJob.id });
  }

  await recordAudit({
    orgId: input.orgId,
    actor: { type: input.actorType, id: input.actorId },
    action: "document.version_created",
    entityType: "document",
    entityId: doc.id,
    metadata: { versionNo: result.versionNo, versionId, sha256: file.sha256, pipelineRunId: result.pipelineRunId, requestedCategory: input.requestedCategory ?? null },
    ip: input.ip,
  });
  await recordMetric(input.orgId, "ingest.new_version", 1);
  return result;
}

export async function listIngestionHistory(orgId: string, limit = 50) {
  return all<{ id: string; action: string; entity_id: string; metadata_json: string | null; created_at: string }>(
    "SELECT id, action, entity_id, metadata_json, created_at FROM audit_events WHERE org_id = ? AND action IN ('document.ingested','document.version_created','document.duplicate_detected') ORDER BY created_at DESC LIMIT ?",
    orgId, limit,
  );
}
