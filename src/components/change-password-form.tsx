"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function ChangePasswordForm() {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    if (newPassword !== confirmPassword) {
      setError("New passwords do not match");
      setBusy(false);
      return;
    }
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "Password could not be changed");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error while changing password");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="current-password">Current or temporary password</label>
        <input id="current-password" className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
      </div>
      <div>
        <label className="label" htmlFor="new-password">New password</label>
        <input id="new-password" className="input" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={12} />
        <p className="mt-1 text-[0.72rem] text-ink-500">At least 12 characters. You will stay signed in on this device; other sessions are revoked.</p>
      </div>
      <div>
        <label className="label" htmlFor="confirm-password">Confirm new password</label>
        <input id="confirm-password" className="input" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required minLength={12} />
      </div>
      {error ? (
        <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p>
      ) : null}
      <button className="btn btn-primary w-full" type="submit" disabled={busy}>
        {busy ? "Updating…" : "Set new password"}
      </button>
    </form>
  );
}
