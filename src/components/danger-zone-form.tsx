"use client";

import { useState } from "react";

type ApiError = { error?: { message?: string } };

export function DangerZoneForm({ mode, orgSlug }: { mode: "workspace" | "account"; orgSlug: string }) {
  const [password, setPassword] = useState("");
  const [confirmSlug, setConfirmSlug] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const endpoint = mode === "workspace" ? "/api/settings/workspace/delete" : "/api/account/delete";
      const body = mode === "workspace" ? { password, confirmSlug } : { password };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as ApiError | null;
        setError(data?.error?.message ?? "Deletion failed");
        return;
      }
      window.location.assign("/login?deleted=1");
    } catch {
      setError("Network error while deleting. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label className="label" htmlFor={`danger-password-${mode}`}>Confirm your password</label>
        <input
          id={`danger-password-${mode}`}
          className="input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </div>
      {mode === "workspace" ? (
        <div>
          <label className="label" htmlFor="danger-confirm-slug">Type <span className="mono">{orgSlug}</span> to confirm</label>
          <input
            id="danger-confirm-slug"
            className="input"
            type="text"
            autoComplete="off"
            value={confirmSlug}
            onChange={(e) => setConfirmSlug(e.target.value)}
            required
          />
        </div>
      ) : null}
      {error ? <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}
      <button className="btn btn-danger" type="submit" disabled={busy}>
        {busy ? "Deleting..." : mode === "workspace" ? "Delete workspace permanently" : "Delete my account"}
      </button>
    </form>
  );
}
