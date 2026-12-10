import { assertSameOrigin, json, readJson } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast } from "@/lib/auth/session";
import { newId, nowIso, randomToken, sha256Hex } from "@/lib/util";
import { run } from "@/lib/db/client";
import { recordAudit } from "@/lib/observability/audit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    const body = await readJson<{ name?: string; scopes?: string[] }>(request, 32_000);
    const name = (body.name ?? "").trim().slice(0, 80);
    if (name.length < 3) throw errors.validation("A key name of at least 3 characters is required");
    const allowedScopes = ["ingest", "read", "review"];
    const requestedScopes = Array.isArray(body.scopes) && body.scopes.length ? body.scopes : ["ingest", "read"];
    const scopes = [...new Set(requestedScopes.map((scope) => String(scope).trim().toLowerCase()))];
    if (!scopes.length || scopes.some((scope) => !allowedScopes.includes(scope))) {
      throw errors.validation(`Scopes must be a subset of ${allowedScopes.join(", ")}`);
    }
    const token = `di_${randomToken(24)}`;
    const id = newId("key");
    run(
      "INSERT INTO api_keys (id, org_id, name, key_hash, prefix, scopes, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)",
      id, user.orgId, name, sha256Hex(token), token.slice(0, 10), scopes.join(","), user.id, nowIso(),
    );
    recordAudit({
      orgId: user.orgId,
      actor: { type: "user", id: user.id },
      action: "api_key.created",
      entityType: "api_key",
      entityId: id,
      metadata: { name, prefix: token.slice(0, 10), scopes },
    });
    return json({ id, name, token, prefix: token.slice(0, 10), scopes }, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
