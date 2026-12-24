import { beforeAll, describe, expect, it } from "vitest";
import { one, run } from "@/lib/db/client";
import { setup, clearOrgDocuments, type TestOrg } from "./helpers";
import { pdfFromPages } from "@/lib/benchmark/generator";
import { ingestDocument } from "@/lib/ingest/ingest-service";
import { drainRun } from "@/lib/pipeline/worker";
import { runRetention } from "@/lib/maintenance/retention";

let org: TestOrg;

beforeAll(async () => {
  const seeded = await setup();
  org = seeded.northwind;
  await clearOrgDocuments(org.orgId);
});

describe("retention and deletion", () => {
  it("soft deletion hides the document but keeps it until retention passes", async () => {
    const bytes = await pdfFromPages([{ lines: [{ text: "INVOICE RETENTION-TEST-1", x: 50, y: 60, size: 14 }] }]);
    const ingest = await ingestDocument({
      orgId: org.orgId, actorId: org.userId, actorType: "user", fileName: "retention.pdf",
      declaredMime: "application/pdf", bytes, source: "upload", note: "Retention fixture",
    });
    await drainRun(ingest.pipelineRunId!, 180_000);

    await run("UPDATE documents SET deleted_at = ?, status='deleted' WHERE id = ?", new Date().toISOString(), ingest.documentId);
    const visible = await one<{ id: string }>("SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL", ingest.documentId);
    expect(visible).toBeUndefined();
    const stillThere = await one<{ id: string }>("SELECT id FROM documents WHERE id = ?", ingest.documentId);
    expect(stillThere?.id).toBe(ingest.documentId);

    await runRetention();
    const afterRecentDelete = await one<{ id: string }>("SELECT id FROM documents WHERE id = ?", ingest.documentId);
    expect(afterRecentDelete?.id).toBe(ingest.documentId);

    // Backdate beyond the 365-day default policy.
    await run("UPDATE documents SET deleted_at = ? WHERE id = ?", new Date(Date.now() - 400 * 24 * 3600 * 1000).toISOString(), ingest.documentId);
    const reports = await runRetention();
    expect(reports.some((r) => r.orgId === org.orgId && r.purgedDocuments >= 1)).toBe(true);
    const purged = await one<{ id: string }>("SELECT id FROM documents WHERE id = ?", ingest.documentId);
    expect(purged).toBeUndefined();
    const versions = await one<{ c: number }>("SELECT COUNT(*) c FROM document_versions WHERE document_id = ?", ingest.documentId);
    expect(versions?.c).toBe(0);
    const audit = await one<{ c: number }>("SELECT COUNT(*) c FROM audit_events WHERE entity_id = ? AND action = 'document.purged'", ingest.documentId);
    expect(audit?.c).toBe(1);
  }, 300_000);
});
