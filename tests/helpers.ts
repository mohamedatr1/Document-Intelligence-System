import { seed } from "@/lib/db/seed";
import { all, one, run } from "@/lib/db/client";
import { CASES } from "@/lib/benchmark/cases";
import { pdfFromPages, scannedPdfFromPages } from "@/lib/benchmark/generator";
import { ingestDocument } from "@/lib/ingest/ingest-service";
import { drainRun } from "@/lib/pipeline/worker";
import { latestRun, listFields, listEvidence, resolveFields, latestCorrections } from "@/lib/documents/queries";
import type { BenchCase } from "@/lib/benchmark/cases";

export type TestOrg = { orgId: string; userId: string; slug: string };

export async function setup(): Promise<{ northwind: TestOrg; contoso: TestOrg }> {
  const seeded = await seed();
  const pick = (slug: string): TestOrg => {
    const org = seeded.orgs.find((o) => o.slug === slug)!;
    const user = seeded.users.find((u) => u.orgSlug === slug && u.role === "owner")!;
    return { orgId: org.id, userId: user.id, slug };
  };
  return { northwind: pick("northwind"), contoso: pick("contoso") };
}

export async function clearOrgDocuments(orgId: string): Promise<void> {
  await run("DELETE FROM documents WHERE org_id = ?", orgId);
}

export async function ingest(benchCase: BenchCase, org: TestOrg, fileName?: string) {
  const bytes = benchCase.scan === "degraded"
    ? await scannedPdfFromPages(benchCase.pages, "degraded", benchCase.key)
    : benchCase.scan === "clean"
      ? await scannedPdfFromPages(benchCase.pages, "clean", benchCase.key)
      : await pdfFromPages(benchCase.pages);
  const result = await ingestDocument({
    orgId: org.orgId,
    actorId: org.userId,
    actorType: "user",
    fileName: fileName ?? `${benchCase.key}.pdf`,
    declaredMime: "application/pdf",
    bytes,
    source: "upload",
    note: "Synthetic test fixture",
  });
  if (result.pipelineRunId) await drainRun(result.pipelineRunId, 300_000);
  return result;
}

export async function ingestBytes(
  org: TestOrg,
  bytes: Buffer,
  fileName = "test.pdf",
  mime = "application/pdf",
  options: { requestedCategory?: string | null } = {},
) {
  const result = await ingestDocument({
    orgId: org.orgId, actorId: org.userId, actorType: "user", fileName, declaredMime: mime, bytes, source: "upload", note: "Synthetic test fixture",
    requestedCategory: options.requestedCategory ?? null,
  });
  if (result.pipelineRunId) await drainRun(result.pipelineRunId, 300_000);
  return result;
}

export async function ingestNewVersion(org: TestOrg, bytes: Buffer, documentId: string, fileName = "version.pdf") {
  const result = await ingestDocument({
    orgId: org.orgId, actorId: org.userId, actorType: "user", fileName, declaredMime: "application/pdf", bytes,
    source: "upload", note: "Synthetic new version fixture", newVersionOf: documentId,
  });
  if (result.pipelineRunId) await drainRun(result.pipelineRunId, 300_000);
  return result;
}

export function caseByKey(key: string): BenchCase {
  return CASES.find((c) => c.key === key)!;
}

export async function resolvedFieldsFor(documentId: string, orgId: string) {
  const doc = (await one<{ current_version_id: string }>("SELECT current_version_id FROM documents WHERE id = ? AND org_id = ?", documentId, orgId))!;
  const runRow = (await latestRun(orgId, documentId))!;
  const fields = await listFields(runRow.id);
  const evidence = await listEvidence(fields.map((f) => f.id));
  const corrections = await latestCorrections(doc.current_version_id);
  return { fields, resolved: resolveFields(fields, evidence, corrections, []), run: runRow, versionId: doc.current_version_id };
}

export async function jobsFor(runId: string) {
  return all<{ stage: string; status: string; attempts: number }>("SELECT stage, status, attempts FROM jobs WHERE pipeline_run_id = ? ORDER BY created_at", runId);
}

export async function userFor(email: string): Promise<{
  id: string; orgId: string; orgName: string; orgSlug: string; email: string; name: string; role: "owner" | "reviewer" | "viewer"; sessionId: string; mustChangePassword: boolean; mfaVerified: boolean; mfaEnabled: boolean; mfaEnrollmentSkipped: boolean; mfaSkipActive: boolean; mfaEnrollmentRequired: boolean;
}> {
  const row = (await one<{ id: string; org_id: string; org_name: string; org_slug: string; email: string; name: string; role: "owner" | "reviewer" | "viewer" }>(
    `SELECT u.id, u.org_id, u.email, u.name, u.role, o.name AS org_name, o.slug AS org_slug
     FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.email = ?`,
    email,
  ))!;
  return {
    id: row.id, orgId: row.org_id, orgName: row.org_name, orgSlug: row.org_slug, email: row.email, name: row.name, role: row.role, sessionId: "test-session", mustChangePassword: false, mfaVerified: true, mfaEnabled: false, mfaEnrollmentSkipped: false, mfaSkipActive: false, mfaEnrollmentRequired: false,
  };
}
