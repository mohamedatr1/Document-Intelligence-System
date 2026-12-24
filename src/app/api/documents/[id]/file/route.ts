import { getSessionUser, assertMfaSatisfied } from "@/lib/auth/session";
import { errors } from "@/lib/errors";
import { one } from "@/lib/db/client";
import { errorResponse } from "@/lib/errors";
import { recordAudit } from "@/lib/observability/audit";
import { blobById, readBlob } from "@/lib/storage/blob-store";
import { getDocumentRow } from "@/lib/documents/queries";

export const runtime = "nodejs";

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    const doc = await getDocumentRow(user.orgId, id);
    if (!doc) throw errors.notFound("Document not found");
    const url = new URL(request.url);
    const versionId = url.searchParams.get("version") ?? doc.current_version_id;
    if (!versionId) throw errors.notFound("Version not found");
    const version = await one<{ blob_id: string; mime: string; sha256: string }>(
      "SELECT blob_id, mime, sha256 FROM document_versions WHERE id = ? AND document_id = ? AND org_id = ?",
      versionId, doc.id, user.orgId,
    );
    if (!version) throw errors.notFound("Version not found");
    const blob = await blobById(version.blob_id);
    if (!blob) throw errors.notFound("File missing from storage");
    const bytes = await readBlob(version.blob_id);

    await recordAudit({
      orgId: user.orgId,
      actor: { type: "user", id: user.id },
      action: "document.file_viewed",
      entityType: "document",
      entityId: doc.id,
      metadata: { versionId, sha256: version.sha256 },
    });

    const asciiName = doc.original_filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": version.mime,
        "content-length": String(bytes.byteLength),
        "content-disposition": `inline; filename="${asciiName}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
