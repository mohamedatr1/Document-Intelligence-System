import { assertSameOrigin, json, readJson } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { getAiSettingsView, saveAiSettings } from "@/lib/extraction/ai-settings";
import { recordAudit } from "@/lib/observability/audit";

export const runtime = "nodejs";

async function requireAdmin() {
  const rawUser = await getSessionUser();
  const user = rawUser ? assertMfaSatisfied(rawUser) : null;
  if (!user) throw errors.unauthorized();
  if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
  return user;
}

export async function GET() {
  try {
    const user = await requireAdmin();
    return json({ settings: await getAiSettingsView(user.orgId) }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireAdmin();
    const body = await readJson<{
      enabled?: boolean;
      provider?: string;
      model?: string;
      baseUrl?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      timeoutMs?: number;
    }>(request, 32_000);
    const previous = await getAiSettingsView(user.orgId);
    const settings = await saveAiSettings({
      orgId: user.orgId,
      userId: user.id,
      settings: body,
    });
    await recordAudit({
      orgId: user.orgId,
      actor: { type: "user", id: user.id },
      action: "settings.ai_extraction_updated",
      entityType: "org",
      entityId: user.orgId,
      metadata: {
        enabled: settings.enabled,
        provider: settings.provider,
        model: settings.model,
        baseUrlHost: (() => { try { return new URL(settings.baseUrl).host; } catch { return ""; } })(),
        apiKeyChanged: Boolean(body.apiKey?.trim()) || Boolean(body.clearApiKey),
        previousProvider: previous.effectiveProvider,
        previousModel: previous.effectiveModel,
      },
    });
    return json({ ok: true, settings }, 200, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
