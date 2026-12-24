import { NextResponse } from "next/server";
import { login, sessionCookieName, sessionCookieOptions } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import { assertSameOrigin, clientIp, rateLimit, readJson } from "@/lib/http";
import { config } from "@/lib/config";
import { recordAudit } from "@/lib/observability/audit";
import { one } from "@/lib/db/client";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);    const ip = clientIp(request) ?? "unknown";
    const body = await readJson<{ email?: string; password?: string }>(request, 32_000);
    if (!body.email || !body.password || body.email.length > 254) {
      return NextResponse.json({ error: { code: "validation_failed", message: "Email and password are required" } }, { status: 422 });
    }
    await rateLimit(`login:${ip}:${body.email.toLowerCase().slice(0, 254)}`, config.rateLimits.loginMaxAttempts, config.rateLimits.loginWindowMs);
    const user = await one<{ org_id: string }>("SELECT org_id FROM users WHERE lower(email) = lower(?)", body.email.trim());
    try {
      const session = await login(body.email, body.password, ip, request.headers.get("user-agent") ?? undefined);
      if (user) {
        await recordAudit({
          orgId: user.org_id,
          actor: { type: "user", id: null },
          action: "auth.login_succeeded",
          entityType: "session",
          entityId: body.email.trim().toLowerCase(),
          ip,
        });
      }
      const res = NextResponse.json({ ok: true });
      res.cookies.set(sessionCookieName(), session.token, sessionCookieOptions(config.sessionTtlHours * 3600));
      return res;
    } catch (err) {
      if (user) {
        await recordAudit({
          orgId: user.org_id,
          actor: { type: "user", id: null },
          action: "auth.login_failed",
          entityType: "session",
          entityId: body.email.trim().toLowerCase(),
          ip,
        });
      }
      throw err;
    }
  } catch (err) {
    return errorResponse(err);
  }
}
