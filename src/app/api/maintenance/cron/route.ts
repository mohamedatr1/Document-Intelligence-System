import { json } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";
import { runRetention } from "@/lib/maintenance/retention";
import { reclaimExpiredLeases } from "@/lib/pipeline/queue";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw errors.unauthorized("Cron secret is not configured");
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${secret}`) throw errors.unauthorized("Invalid cron authorization");
    const reclaimed = await reclaimExpiredLeases("cron");
    const retention = await runRetention();
    return json({ ok: true, reclaimed, retention }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
