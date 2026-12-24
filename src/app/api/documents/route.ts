import { del, get } from "@vercel/blob";
import { assertContentLength, assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { ingestDocument } from "@/lib/ingest/ingest-service";
import { parseCategoryOverride } from "@/lib/documents/categories";
import { config } from "@/lib/config";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_FILES = 10;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "reviewer")) throw errors.forbidden("Reviewer role required to ingest documents");
    await rateLimit(`upload:${user.orgId}`, config.rateLimits.uploadMaxPerMinute, 60_000);

    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = await readJson<{
        uploads?: { pathname?: string; fileName?: string; mime?: string }[];
        note?: string | null;
        newVersionOf?: string | null;
        category?: string | null;
      }>(request, 64_000);
      let requestedCategory = null;
      try {
        requestedCategory = parseCategoryOverride(body.category);
      } catch (err) {
        throw errors.validation((err as Error).message);
      }
      const uploads = Array.isArray(body.uploads) ? body.uploads.slice(0, MAX_FILES) : [];
      if (!uploads.length) throw errors.validation("At least one uploaded file is required");
      const note = typeof body.note === "string" ? body.note.slice(0, 500) : null;
      const newVersionOf = typeof body.newVersionOf === "string" && body.newVersionOf ? body.newVersionOf : null;
      const idempotencyKey = request.headers.get("idempotency-key");
      const ip = clientIp(request);
      const results: unknown[] = [];
      for (const item of uploads) {
        const pathname = typeof item.pathname === "string" ? item.pathname : "";
        const fileName = typeof item.fileName === "string" ? item.fileName.slice(0, 255) : "upload";
        try {
          if (!pathname.startsWith(`uploads/${user.orgId}/`)) throw new Error("Invalid upload path");
          const blob = await get(pathname, { access: "private" });
          if (!blob || blob.statusCode !== 200) throw new Error("Uploaded file was not found");
          const bytes = Buffer.from(await new Response(blob.stream).arrayBuffer());
          if (bytes.length > config.maxUploadBytes) throw new Error(`File exceeds ${(config.maxUploadBytes / 1024 / 1024).toFixed(0)} MB limit`);
          try {
            const result = await ingestDocument({
              orgId: user.orgId,
              actorId: user.id,
              actorType: "user",
              fileName,
              declaredMime: typeof item.mime === "string" ? item.mime : "",
              bytes,
              source: uploads.length > 1 ? "batch" : "upload",
              note,
              newVersionOf,
              requestedCategory,
              idempotencyKey,
              ip,
            });
            results.push({ fileName, ok: true, ...result });
          } finally {
            try { await del(pathname); } catch { /* uploaded blob already removed */ }
          }
        } catch (err) {
          results.push({ fileName, ok: false, error: err instanceof Error ? err.message : "Ingestion failed" });
        }
      }
      const anyAccepted = results.some((r) => (r as { ok?: boolean }).ok);
      return json({ results }, anyAccepted ? 201 : 422);
    }

    assertContentLength(request, config.security.maxBatchBytes);

    const form = await request.formData();
    const files = form.getAll("files").filter((f): f is File => f instanceof File);
    if (!files.length) {
      const single = form.get("file");
      if (single instanceof File) files.push(single);
    }
    if (!files.length) throw errors.validation("At least one file is required");
    if (files.length > MAX_FILES) throw errors.validation(`At most ${MAX_FILES} files can be uploaded per request`);
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > config.security.maxBatchBytes) {
      throw errors.payload(`Batch exceeds the ${Math.round(config.security.maxBatchBytes / 1024 / 1024)} MB limit`);
    }

    const note = typeof form.get("note") === "string" ? String(form.get("note")).slice(0, 500) : null;
    const newVersionOf = typeof form.get("newVersionOf") === "string" && form.get("newVersionOf") ? String(form.get("newVersionOf")) : null;
    let requestedCategory = null;
    try {
      requestedCategory = parseCategoryOverride(form.get("category") === null ? null : String(form.get("category")));
    } catch (err) {
      throw errors.validation((err as Error).message);
    }
    const idempotencyKey = request.headers.get("idempotency-key");
    const ip = clientIp(request);

    const results: unknown[] = [];
    for (const file of files) {
      if (file.size > config.maxUploadBytes) {
        results.push({ fileName: file.name, ok: false, error: `File exceeds ${(config.maxUploadBytes / 1024 / 1024).toFixed(0)} MB limit` });
        continue;
      }
      const bytes = Buffer.from(await file.arrayBuffer());
      try {
        const result = await ingestDocument({
          orgId: user.orgId,
          actorId: user.id,
          actorType: "user",
          fileName: file.name || "upload",
          declaredMime: file.type,
          bytes,
          source: files.length > 1 ? "batch" : "upload",
          note,
          newVersionOf,
          requestedCategory,
          idempotencyKey,
          ip,
        });
        results.push({ fileName: file.name, ok: true, ...result });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Ingestion failed";
        results.push({ fileName: file.name, ok: false, error: message });
      }
    }

    const anyAccepted = results.some((r) => (r as { ok?: boolean }).ok);
    return json({ results }, anyAccepted ? 201 : 422);
  } catch (err) {
    return errorResponse(err);
  }
}
