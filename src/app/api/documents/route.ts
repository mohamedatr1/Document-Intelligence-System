import { assertContentLength, assertSameOrigin, clientIp, json, rateLimit } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { ingestDocument } from "@/lib/ingest/ingest-service";
import { config } from "@/lib/config";

export const runtime = "nodejs";
export const maxDuration = 120;

const MAX_FILES = 10;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "reviewer")) throw errors.forbidden("Reviewer role required to ingest documents");
    rateLimit(`upload:${user.orgId}`, config.rateLimits.uploadMaxPerMinute, 60_000);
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
