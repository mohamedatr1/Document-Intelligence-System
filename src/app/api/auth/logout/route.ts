import { NextResponse } from "next/server";
import { destroySession, getSessionUser, sessionCookieName } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import { assertSameOrigin } from "@/lib/http";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (user) await destroySession(user.sessionId);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(sessionCookieName(), "", { path: "/", maxAge: 0 });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
