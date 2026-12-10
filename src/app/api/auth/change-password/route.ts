import { assertSameOrigin, json, readJson } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { changeOwnPassword } from "@/lib/auth/user-admin";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (!user) throw errors.unauthorized();
    const body = await readJson<{ currentPassword?: string; newPassword?: string }>(request, 32_000);
    if (!body.currentPassword || !body.newPassword) throw errors.validation("Current and new passwords are required");
    const result = await changeOwnPassword(user, body.currentPassword, body.newPassword);
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
