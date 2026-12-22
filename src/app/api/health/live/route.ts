import { ensureDatabaseReady } from "@/lib/db/client";
import { json } from "@/lib/http";

export const runtime = "nodejs";

/** Unauthenticated liveness probe for load balancers and container health checks. */
export async function GET() {
  try {
    await ensureDatabaseReady();
    return json({ ok: true, timestamp: new Date().toISOString() }, 200, { "cache-control": "no-store" });
  } catch {
    return json({ ok: false }, 503, { "cache-control": "no-store" });
  }
}
