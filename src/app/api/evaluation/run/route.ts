import { assertSameOrigin, json, readJson } from "@/lib/http";
import { getSessionUser, roleAtLeast, assertMfaSatisfied } from "@/lib/auth/session";
import { errorResponse, errors } from "@/lib/errors";
import { runEvaluation } from "@/lib/evaluation/runner";
import { one } from "@/lib/db/client";
import { recordAudit } from "@/lib/observability/audit";
import { terminateOcrWorker } from "@/lib/documents/ocr";
import { config } from "@/lib/config";

export const runtime = "nodejs";
export const maxDuration = 300;

let evaluationInProgress = false;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const rawUser = await getSessionUser();
    const user = rawUser ? assertMfaSatisfied(rawUser) : null;
    if (!user) throw errors.unauthorized();
    if (!roleAtLeast(user.role, "admin")) throw errors.forbidden("Admin role required");
    if (evaluationInProgress) throw errors.conflict("An evaluation run is already in progress");

    const body = (await readJson<{ provider?: string }>(request).catch(() => ({}))) as { provider?: string };
    const allowed = ["heuristic", "opencode-go", "openai"] as const;
    const provider = allowed.includes(body.provider as (typeof allowed)[number])
      ? (body.provider as (typeof allowed)[number])
      : "heuristic";

    const org = await one<{ id: string }>("SELECT id FROM orgs WHERE slug = 'eval-lab'");
    const runner = await one<{ id: string }>("SELECT id FROM users WHERE email = 'system@eval-lab.test'");
    if (!org || !runner) throw errors.conflict("Evaluation organisation is not seeded. Run npm run seed.");

    if (provider === "opencode-go" && !config.extraction.opencodeGo.apiKey) {
      throw errors.conflict("OpenCode Go is not configured (OPENCODE_GO_API_KEY missing).");
    }
    if (provider === "openai" && !config.extraction.openai.apiKey) {
      throw errors.conflict("The OpenAI-compatible provider is not configured (OPENAI_API_KEY missing).");
    }

    evaluationInProgress = true;
    try {
      const outcome = await runEvaluation({ orgId: org.id, actorId: runner.id, providerKey: provider });
      await recordAudit({
        orgId: user.orgId,
        actor: { type: "user", id: user.id },
        action: "evaluation.completed",
        entityType: "evaluation_run",
        entityId: outcome.evalRunId,
        metadata: { cases: outcome.metrics.cases, provider: outcome.provider, fieldNormalizedAccuracy: outcome.metrics.fieldNormalizedAccuracy },
      });
      return json({
        evalRunId: outcome.evalRunId,
        metrics: outcome.metrics,
        provider: outcome.provider,
        datasetHash: outcome.datasetHash,
        failures: outcome.failures,
      });
    } finally {
      evaluationInProgress = false;
      await terminateOcrWorker();
    }
  } catch (err) {
    return errorResponse(err);
  }
}
