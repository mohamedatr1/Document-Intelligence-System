import { assertSameOrigin, json, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, assertMfaSatisfied } from "@/lib/auth/session";
import { addDocumentNote } from "@/lib/documents/review-service";

export const runtime = "nodejs";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    const body = await readJson<{ note?: string }>(request);
    if (!body.note || body.note.trim().length < 3) throw errors.validation("A note of at least 3 characters is required");
    return json(await addDocumentNote({ orgId: user.orgId, user, docId: id, note: body.note.trim() }));
  } catch (err) {
    return errorResponse(err);
  }
}
