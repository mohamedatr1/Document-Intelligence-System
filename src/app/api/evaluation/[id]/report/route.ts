import fs from "node:fs";
import path from "node:path";
import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { config } from "@/lib/config";
import { one } from "@/lib/db/client";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    const { id } = await ctx.params;
    if (!/^eval_[a-f0-9]{24}$/.test(id)) throw errors.validation("Invalid evaluation id");
    const row = await one<{ id: string; org_id: string; org_slug: string; report_json: string | null }>(
      `SELECT r.id, r.org_id, o.slug AS org_slug, r.report_json
       FROM evaluation_runs r JOIN orgs o ON o.id = r.org_id
       WHERE r.id = ?`,
      id,
    );
    if (!row) throw errors.notFound("Evaluation run not found");
    const sameOrg = row.org_id === user.orgId;
    const systemBenchmark = row.org_slug === "eval-lab" && roleAtLeast(user.role, "admin");
    if (!sameOrg && !systemBenchmark) throw errors.notFound("Evaluation run not found");
    let body: string | Buffer | null = row.report_json ?? null;
    if (!body) {
      const file = path.join(config.benchmarkRunsDir, `${id}.json`);
      if (fs.existsSync(file)) body = fs.readFileSync(file);
    }
    if (!body) throw errors.notFound("Report file is no longer available");
    return new Response(typeof body === "string" ? body : new Uint8Array(body), {
      headers: { "content-type": "application/json", "content-disposition": `attachment; filename="${id}.json"`, "cache-control": "no-store" },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
