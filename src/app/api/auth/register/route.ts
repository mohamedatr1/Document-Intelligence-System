import { config } from "@/lib/config";
import { registerClientProfile } from "@/lib/auth/account";
import { publicAppOrigin, sendEmailVerificationEmail } from "@/lib/email/account-emails";
import { assertSameOrigin, clientIp, json, rateLimit, readJson } from "@/lib/http";
import { errorResponse, errors } from "@/lib/errors";
import { log } from "@/lib/observability/logging";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request) ?? "unknown";
    await rateLimit(`register:${ip}`, 20, 60 * 60_000);
    const body = await readJson<{ name?: string; email?: string; password?: string; orgName?: string }>(request, 32_000);
    if (!body.name || !body.email || !body.password || !body.orgName) {
      throw errors.validation("Name, email, password and company/workspace name are required");
    }
    let created: Awaited<ReturnType<typeof registerClientProfile>>;
    try {
      created = await registerClientProfile({
        name: body.name,
        email: body.email,
        password: body.password,
        orgName: body.orgName,
      }, ip);
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw errors.conflict("An account with this email already exists");
      throw err;
    }
    try {
      await sendEmailVerificationEmail({
        to: created.email,
        name: body.name,
        token: created.verificationToken,
        origin: publicAppOrigin(request, config.security.publicOrigins),
      });
    } catch (err) {
      log.error("email.verification_failed", {
        errorName: err instanceof Error ? err.name : "UnknownError",
        detail: err instanceof Error ? err.message.slice(0, 300) : "Unknown error",
      });
    }
    return json({
      ok: true,
      message: "Profile created. Check your email to verify your account before signing in.",
      orgSlug: created.orgSlug,
    }, 201, { "cache-control": "no-store" });
  } catch (err) {
    return errorResponse(err);
  }
}
