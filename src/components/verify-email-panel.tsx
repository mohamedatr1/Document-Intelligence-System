"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type ApiError = { error?: { message?: string } };

export function VerifyEmailPanel({ token, sent }: { token: string; sent: boolean }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "verifying" | "verified" | "error">(token ? "verifying" : "idle");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    (async () => {
      try {
        const res = await fetch("/api/auth/verify-email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const data = (await res.json().catch(() => null)) as { message?: string } & ApiError | null;
        if (!res.ok) {
          setError(data?.error?.message ?? "This verification link is invalid or has expired.");
          setState("error");
          return;
        }
        setMessage(data?.message ?? "Email verified. You can sign in now.");
        setState("verified");
      } catch {
        setError("Network error while verifying your email. Please retry.");
        setState("error");
      }
    })();
  }, [token]);

  async function resend(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => null)) as { message?: string } & ApiError | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not resend the verification email.");
        return;
      }
      setMessage(data?.message ?? "If an unverified account exists for that email, a new verification link has been sent.");
    } catch {
      setError("Network error while requesting a new verification email. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  if (token) {
    return (
      <div className="space-y-4">
        {state === "verifying" ? <p role="status" className="text-[0.82rem] text-ink-600">Verifying your email address…</p> : null}
        {state === "verified" ? (
          <>
            <p role="status" className="rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">{message}</p>
            <Link className="btn btn-primary w-full" href="/login?verified=1">Go to sign in</Link>
          </>
        ) : null}
        {state === "error" ? (
          <>
            <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p>
            <Link className="btn w-full" href="/verify-email">Request a new verification email</Link>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <form onSubmit={resend} className="space-y-4">
      {sent ? (
        <p role="status" className="rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">
          Check your inbox for the verification link. It expires in 24 hours.
        </p>
      ) : null}
      <div>
        <label className="label" htmlFor="verify-email">Work email</label>
        <input id="verify-email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} />
      </div>
      {message ? <p role="status" className="rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">{message}</p> : null}
      {error ? <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}
      <button className="btn btn-primary w-full" type="submit" disabled={busy}>
        {busy ? "Sending…" : "Send verification email"}
      </button>
    </form>
  );
}
