import { assertSameOrigin, json, readJson } from "@/lib/http";
import { getSessionUser, roleAtLeast, type Role, assertMfaSatisfied } from "@/lib/auth/session";
import { resetUserPassword, setUserActive, setUserRole } from "@/lib/auth/user-admin";
import { errorResponse, errors } from "@/lib/errors";

export const runtime = "nodejs";

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    const { id } = await ctx.params;
    const body = await readJson<{ isActive?: boolean; role?: Role }>(request, 32_000);
    if (typeof body.isActive === "boolean") return json(await setUserActive(user, id, body.isActive));
    if (body.role) return json(await setUserRole(user, id, body.role));
    throw errors.validation("Provide isActive or role");
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    const { id } = await ctx.params;
    const body = (await readJson<{ password?: string }>(request, 32_000).catch(() => ({}))) as { password?: string };
    return json(await resetUserPassword(user, id, body.password || undefined));
  } catch (err) {
    return errorResponse(err);
  }
}
