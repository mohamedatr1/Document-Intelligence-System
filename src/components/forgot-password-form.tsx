"use client";

import { useState } from "react";

type ApiError = { error?: { message?: string } };

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => null)) as { message?: string } & ApiError | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not request a password reset");
        return;
      }
      setMessage(data?.message ?? "If an account exists for that email, a password reset link has been sent.");
      setSubmitted(true);
    } catch {
      setError("Network error while requesting a password reset. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  if (submitted) {
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">{message}</p>
        <p className="text-[0.78rem] text-ink-500">Check your inbox and spam folder. The link expires in 30 minutes.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="forgot-email">Work email</label>
        <input id="forgot-email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} />
      </div>
      {error ? <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}
      <button className="btn btn-primary w-full" type="submit" disabled={busy}>
        {busy ? "Sending reset link..." : "Send reset link"}
      </button>
    </form>
  );
}
