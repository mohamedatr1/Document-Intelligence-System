import { config } from "./config";
import { one, run } from "./db/client";
import { AppError, errors } from "./errors";
import { safeJsonParse } from "./util";

export type OrgQuota = {
  maxDocumentsPerMonth: number;
  maxStorageBytes: number;
  maxMembers: number;
};

export type OrgUsage = {
  documentsThisMonth: number;
  storageBytes: number;
  members: number;
};

const DEFAULTS: OrgQuota = {
  maxDocumentsPerMonth: config.quotas.maxDocumentsPerMonth,
  maxStorageBytes: config.quotas.maxStorageBytes,
  maxMembers: config.quotas.maxMembers,
};

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export async function getOrgQuota(orgId: string): Promise<OrgQuota> {
  const row = await one<{ value_json: string }>("SELECT value_json FROM org_settings WHERE org_id = ? AND key = 'quota'", orgId);
  const override = safeJsonParse<Partial<OrgQuota>>(row?.value_json ?? null, {});
  return {
    maxDocumentsPerMonth: positiveInt(override.maxDocumentsPerMonth, DEFAULTS.maxDocumentsPerMonth),
    maxStorageBytes: positiveInt(override.maxStorageBytes, DEFAULTS.maxStorageBytes),
    maxMembers: positiveInt(override.maxMembers, DEFAULTS.maxMembers),
  };
}

function startOfUtcMonth(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export async function getOrgUsage(orgId: string): Promise<OrgUsage> {
  const monthStart = startOfUtcMonth();
  const docs = await one<{ c: number }>("SELECT COUNT(*) c FROM documents WHERE org_id = ? AND created_at >= ?", orgId, monthStart);
  const storage = await one<{ bytes: number }>(
    `SELECT COALESCE((
       SELECT SUM(b.size) FROM document_versions v JOIN blobs b ON b.id = v.blob_id WHERE v.org_id = ?
     ), 0) + COALESCE((
       SELECT SUM(b.size) FROM pages p
       JOIN document_versions v ON v.id = p.document_version_id
       JOIN blobs b ON b.id = p.image_blob_id
       WHERE v.org_id = ? AND p.image_blob_id IS NOT NULL
     ), 0) AS bytes`,
    orgId, orgId,
  );
  const members = await one<{ c: number }>("SELECT COUNT(*) c FROM users WHERE org_id = ? AND is_active = 1", orgId);
  return {
    documentsThisMonth: Number(docs?.c ?? 0),
    storageBytes: Number(storage?.bytes ?? 0),
    members: Number(members?.c ?? 0),
  };
}

export async function lockOrgQuota(orgId: string): Promise<void> {
  // Serialises quota check + write per organisation inside the current transaction.
  await run("SELECT pg_advisory_xact_lock(hashtext(?))", orgId);
}

export async function assertIngestQuota(orgId: string, additionalBytes: number, isNewDocument: boolean): Promise<void> {
  const [quota, usage] = await Promise.all([getOrgQuota(orgId), getOrgUsage(orgId)]);
  if (isNewDocument && usage.documentsThisMonth >= quota.maxDocumentsPerMonth) {
    throw new AppError(
      `Monthly document quota reached (${quota.maxDocumentsPerMonth} documents). Contact support to raise the limit.`,
      403, "quota_exceeded",
    );
  }
  if (usage.storageBytes + additionalBytes > quota.maxStorageBytes) {
    throw new AppError(
      `Workspace storage quota reached (${Math.round(quota.maxStorageBytes / 1024 / 1024)} MB). Delete documents or raise the limit.`,
      403, "quota_exceeded",
    );
  }
}

export async function assertStorageQuota(orgId: string, additionalBytes: number): Promise<void> {
  const [quota, usage] = await Promise.all([getOrgQuota(orgId), getOrgUsage(orgId)]);
  if (usage.storageBytes + additionalBytes > quota.maxStorageBytes) {
    throw new AppError(
      `Workspace storage quota reached (${Math.round(quota.maxStorageBytes / 1024 / 1024)} MB). Delete documents or raise the limit.`,
      403, "quota_exceeded",
    );
  }
}

export async function assertMemberQuota(orgId: string): Promise<void> {
  const [quota, usage] = await Promise.all([getOrgQuota(orgId), getOrgUsage(orgId)]);
  if (usage.members >= quota.maxMembers) {
    throw errors.forbidden(`Organisation member quota reached (${quota.maxMembers} active members)`);
  }
}
