import { one } from "@/lib/db/client";
import { config } from "@/lib/config";
import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let database = "ok";
  try {
    await one<{ ok: number }>("SELECT 1 AS ok");
  } catch {
    database = "error";
  }
  const storageConfigured = config.security.allowedMime.length > 0 && Boolean(
    process.env.DOC_INTEL_BLOB_DRIVER === "local" ||
    process.env.BLOB_READ_WRITE_TOKEN ||
    process.env.BLOB_STORE_ID ||
    !process.env.VERCEL,
  );
  const ok = database === "ok" && storageConfigured;
  return json({
    ok,
    checks: { database, storage: storageConfigured ? "configured" : "missing" },
    timestamp: new Date().toISOString(),
  }, ok ? 200 : 503, { "cache-control": "no-store" });
}
