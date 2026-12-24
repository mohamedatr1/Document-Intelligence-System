import { assertContentLength, clientIp, json, rateLimit } from "@/lib/http";
import { requireApiKey, requireApiScope } from "@/lib/auth/session";
import { errors } from "@/lib/errors";
import { errorResponse } from "@/lib/errors";
import { config, providerStatus } from "@/lib/config";
import { ingestDocument } from "@/lib/ingest/ingest-service";
import { parseCategoryOverride } from "@/lib/documents/categories";
import { listDocuments } from "@/lib/documents/queries";

export const runtime = "nodejs";
export const maxDuration = 120;

async function readIngestRequest(request: Request): Promise<{ bytes: Buffer; fileName: string; mime: string; category?: string | null }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file") ?? form.get("files");
    if (!(file instanceof File)) throw errors.validation("multipart request must include a 'file' field");
    const category = form.get("category");
    return { bytes: Buffer.from(await file.arrayBuffer()), fileName: file.name || "upload", mime: file.type, category: typeof category === "string" ? category : null };
  }
  const fileName = request.headers.get("x-filename");
  if (!fileName) throw errors.validation("Provide multipart/form-data with a file field, or a raw body plus X-Filename header");
  const bytes = Buffer.from(await request.arrayBuffer());
  if (!bytes.length) throw errors.validation("Request body is empty");
  return { bytes, fileName, mime: contentType.split(";")[0] || "application/octet-stream", category: request.headers.get("x-category") };
}

export async function POST(request: Request) {
  try {
    const principal = await requireApiKey(request);
    requireApiScope(principal, "ingest");
    await rateLimit(`api-ingest:${principal.keyId}`, 120, 60_000);
    assertContentLength(request, config.maxUploadBytes);
    const { bytes, fileName, mime, category } = await readIngestRequest(request);
    let requestedCategory = null;
    try {
      requestedCategory = parseCategoryOverride(category);
    } catch (err) {
      throw errors.validation((err as Error).message);
    }
    if (bytes.length > config.maxUploadBytes) throw errors.payload(`File exceeds ${(config.maxUploadBytes / 1024 / 1024).toFixed(0)} MB limit`);
    const result = await ingestDocument({
      orgId: principal.orgId,
      actorId: principal.keyId,
      actorType: "api_key",
      fileName,
      declaredMime: mime,
      bytes,
      source: "api",
      requestedCategory,
      idempotencyKey: request.headers.get("idempotency-key"),
      newVersionOf: request.headers.get("x-new-version-of"),
      ip: clientIp(request),
    });
    const status = result.duplicate ? 200 : 202;
    return json({ ...result, provider: providerStatus() }, status);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function GET(request: Request) {
  try {
    const principal = await requireApiKey(request);
    requireApiScope(principal, "read");
    const url = new URL(request.url);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 100);
    const result = await listDocuments(principal.orgId, { status: url.searchParams.get("status") ?? undefined, limit });
    return json({
      data: result.rows.map((d) => ({
        id: d.id, title: d.title, status: d.status, category: d.category, createdAt: d.created_at, updatedAt: d.updated_at,
      })),
      total: result.total,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
