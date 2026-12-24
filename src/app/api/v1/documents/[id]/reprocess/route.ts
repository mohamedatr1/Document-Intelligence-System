import { errors } from "@/lib/errors";
import { requireApiKey, requireApiScope } from "@/lib/auth/session";
import { json, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { reprocessDocument } from "@/lib/documents/review-service";

export const runtime = "nodejs";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const principal = await requireApiKey(request);
    requireApiScope(principal, "review");
    const { id } = await ctx.params;
    const body = (await readJson<{ provider?: string; category?: string }>(request).catch(() => ({}))) as { provider?: string; category?: string };
    const result = await reprocessDocument({
      orgId: principal.orgId,
      actor: { id: principal.keyId, type: "api_key" },
      docId: id,
      providerKey: body.provider,
      category: body.category ?? null,
    });
    return json(result, 202);
  } catch (err) {
    return errorResponse(err);
  }
}
