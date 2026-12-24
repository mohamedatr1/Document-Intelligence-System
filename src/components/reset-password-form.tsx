"use client";

import Link from "next/link";
import { useState } from "react";

type ApiError = { error?: { message?: string } };

export function ResetPasswordForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    if (password.length < 12) {
      setError("Password must be at least 12 characters");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as ApiError | null;
        setError(data?.error?.message ?? "Could not reset your password");
        return;
      }
      setDone(true);
    } catch {
      setError("Network error while resetting your password. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">
          Your password has been updated. You can now sign in with your new password.
        </p>
        <Link className="btn btn-primary w-full" href="/login?reset=1">Go to sign in</Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="reset-password">New password</label>
        <input id="reset-password" className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} maxLength={128} />
        <p className="mt-1 text-[0.72rem] text-ink-500">Use at least 12 characters.</p>
      </div>
      <div>
        <label className="label" htmlFor="reset-confirm">Confirm new password</label>
        <input id="reset-confirm" className="input" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required minLength={12} maxLength={128} />
      </div>
      {error ? <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}
      <button className="btn btn-primary w-full" type="submit" disabled={busy}>
        {busy ? "Updating password..." : "Set new password"}
      </button>
    </form>
  );
}
