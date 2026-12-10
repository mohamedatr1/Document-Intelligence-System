import { assertSameOrigin, json, readJson } from "@/lib/http";
import { getSessionUser, roleAtLeast, type Role, assertMfaSatisfied } from "@/lib/auth/session";
import { createUser } from "@/lib/auth/user-admin";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    const body = await readJson<{ email?: string; name?: string; role?: Role; password?: string }>(request, 32_000);
    if (!body.email || !body.name || !body.role) throw errors.validation("Name, email and role are required");
    const created = await createUser(user, {
      email: body.email,
      name: body.name,
      role: body.role,
      password: body.password || undefined,
    });
    return json(created, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
