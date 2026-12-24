import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { assertSameOrigin, json } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";
import { getSessionUser, assertMfaSatisfied, roleAtLeast } from "@/lib/auth/session";
import { config } from "@/lib/config";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as HandleUploadBody;
    if (body.type === "blob.upload-completed") return json({ ok: true });

    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "reviewer")) throw errors.forbidden("Reviewer role required to upload documents");
    const pathname = body.type === "blob.generate-client-token" ? body.payload.pathname : "";
    if (!pathname.startsWith(`uploads/${user.orgId}/`)) throw errors.validation("Invalid upload destination");

    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (requestedPathname) => {
        if (!requestedPathname.startsWith(`uploads/${user.orgId}/`)) throw errors.validation("Invalid upload destination");
        return {
          allowedContentTypes: [
            "application/pdf",
            "image/png",
            "image/jpeg",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "text/csv",
            "application/csv",
            "application/vnd.ms-excel",
            "text/tab-separated-values",
            "text/plain",
            "text/markdown",
            "application/json",
            "application/octet-stream",
          ],
          maximumSizeInBytes: config.maxUploadBytes,
          addRandomSuffix: true,
        };
      },
    });
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
