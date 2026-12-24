"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type ApiError = { error?: { message?: string } };

export function RegisterForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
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
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, orgName, email, password }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as ApiError | null;
        setError(data?.error?.message ?? "Could not create your profile");
        return;
      }
      router.push("/verify-email?sent=1");
      router.refresh();
    } catch {
      setError("Network error while creating your profile. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="register-name">Full name</label>
        <input id="register-name" className="input" type="text" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
      </div>
      <div>
        <label className="label" htmlFor="register-org">Company or workspace name</label>
        <input id="register-org" className="input" type="text" autoComplete="organization" value={orgName} onChange={(e) => setOrgName(e.target.value)} required minLength={2} maxLength={120} />
        <p className="mt-1 text-[0.72rem] text-ink-500">Each client gets a private workspace; documents are not shared between workspaces.</p>
      </div>
      <div>
        <label className="label" htmlFor="register-email">Work email</label>
        <input id="register-email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} />
      </div>
      <div>
        <label className="label" htmlFor="register-password">Password</label>
        <input id="register-password" className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} maxLength={128} />
        <p className="mt-1 text-[0.72rem] text-ink-500">Use at least 12 characters.</p>
      </div>
      <div>
        <label className="label" htmlFor="register-confirm">Confirm password</label>
        <input id="register-confirm" className="input" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required minLength={12} maxLength={128} />
      </div>
      {error ? <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}
      <button className="btn btn-primary w-full" type="submit" disabled={busy}>
        {busy ? "Creating profile..." : "Create profile"}
      </button>
    </form>
  );
}
