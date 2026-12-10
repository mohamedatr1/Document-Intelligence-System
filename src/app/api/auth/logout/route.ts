import { NextResponse } from "next/server";
import { destroySession, getSessionUser, SESSION_COOKIE } from "@/lib/auth/session";
import { errorResponse } from "@/lib/errors";
import { assertSameOrigin } from "@/lib/http";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await getSessionUser();
    if (user) destroySession(user.sessionId);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
