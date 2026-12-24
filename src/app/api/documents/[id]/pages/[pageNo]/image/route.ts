import { errors } from "@/lib/errors";
import { getSessionUser, assertMfaSatisfied } from "@/lib/auth/session";
import { one } from "@/lib/db/client";
import { errorResponse } from "@/lib/errors";
import { readBlob } from "@/lib/storage/blob-store";

export const runtime = "nodejs";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string; pageNo: string }> }) {
  try {
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id, pageNo } = await ctx.params;
    const pageNumber = Number(pageNo);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) throw errors.validation("Invalid page number");
    const row = await one<{ image_blob_id: string | null }>(
      `SELECT p.image_blob_id FROM pages p
       JOIN document_versions v ON v.id = p.document_version_id
       WHERE p.document_version_id = v.id AND v.document_id = ? AND v.org_id = ? AND p.page_no = ?
         AND v.id = (SELECT current_version_id FROM documents WHERE id = ?)`,
      id, user.orgId, pageNumber, id,
    );
    if (!row) throw errors.notFound("Page not found");
    if (!row.image_blob_id) throw errors.notFound("Page image has not been rendered");
    const bytes = await readBlob(row.image_blob_id);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "image/png",
        "content-length": String(bytes.byteLength),
        "cache-control": "private, max-age=60",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
