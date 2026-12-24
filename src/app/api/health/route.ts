import { errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { json } from "@/lib/http";
import { errorResponse } from "@/lib/errors";
import { queueStats, providerFailureCount } from "@/lib/observability/metrics";
import { listWorkers } from "@/lib/documents/queries";
import { providerStatus } from "@/lib/config";

export const runtime = "nodejs";

export async function GET() {
  try {
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    return json({
      ok: true,
      queue: await queueStats(user.orgId),
      workers: roleAtLeast(user.role, "admin") ? await listWorkers() : [],
      provider: providerStatus(),
      providerFailures24h: await providerFailureCount(user.orgId),
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
