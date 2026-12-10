"use client";

import { useState } from "react";

type KeyRow = { id: string; name: string; prefix: string; scopes?: string | null; expires_at?: string | null; created_at: string; last_used_at: string | null; revoked_at: string | null };

export function ApiKeyManager({ initialKeys }: { initialKeys: KeyRow[] }) {
  const [keys, setKeys] = useState(initialKeys);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["ingest", "read"]);
  const [expiresInDays, setExpiresInDays] = useState<string>("");
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setToken(null);
    try {
      const res = await fetch("/api/settings/api-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, scopes, expiresInDays: expiresInDays ? Number(expiresInDays) : undefined }),
      });
      const data = (await res.json().catch(() => null)) as { id?: string; token?: string; name?: string; prefix?: string; scopes?: string[]; error?: { message?: string } } | null;
      if (!res.ok || !data?.id) {
        setError(data?.error?.message ?? "Could not create key");
        return;
      }
      setToken(data.token ?? null);
      setKeys((prev) => [{ id: data.id!, name: data.name ?? name, prefix: data.prefix ?? "", scopes: (data.scopes ?? scopes).join(","), expires_at: (data as { expiresAt?: string | null }).expiresAt ?? null, created_at: new Date().toISOString(), last_used_at: null, revoked_at: null }, ...prev]);
      setName("");
    } catch {
      setError("Network error while creating API key");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/settings/api-keys/${id}`, { method: "DELETE" });
      if (res.ok) setKeys((prev) => prev.map((k) => (k.id === id ? { ...k, revoked_at: new Date().toISOString() } : k)));
      else setError("Could not revoke API key");
    } catch {
      setError("Network error while revoking API key");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!token) return;
    await navigator.clipboard.writeText(token).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div>
      <form onSubmit={create} className="flex flex-wrap items-end gap-3">
        <label className="min-w-[200px] flex-1">
          <span className="label">New key name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="ERP integration" maxLength={80} />
        </label>
        <fieldset>
          <legend className="label">Scopes</legend>
          <div className="flex gap-3 text-[0.8rem]">
            {(["ingest", "read", "review"] as const).map((scope) => (
              <label key={scope} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={(e) => setScopes((prev) => (e.target.checked ? [...prev, scope] : prev.filter((s) => s !== scope)))}
                />
                <span className="mono">{scope}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="w-36">
          <span className="label">Expires in (days)</span>
          <input className="input" type="number" min={1} max={3650} value={expiresInDays} onChange={(e) => setExpiresInDays(e.target.value)} placeholder="Never" />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy || name.trim().length < 3 || scopes.length === 0}>{busy ? "Creating…" : "Create API key"}</button>
      </form>
      {error ? <p role="alert" className="mt-2 text-[0.76rem] text-danger">{error}</p> : null}
      {token ? (
        <div className="mt-3 rounded-md border border-[#eed7ac] bg-warn-soft p-3">
          <p className="text-[0.76rem] font-semibold text-warn">Copy this key now — it is shown only once.</p>
          <div className="mt-1 flex items-center gap-2">
            <code className="mono break-all rounded bg-white px-2 py-1">{token}</code>
            <button type="button" className="btn btn-sm" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
          </div>
        </div>
      ) : null}

      <div className="mt-3 overflow-x-auto">
        <table className="table">
          <thead><tr><th>Name</th><th>Prefix</th><th>Scopes</th><th>Expires</th><th>Created</th><th>Last used</th><th>State</th><th /></tr></thead>
          <tbody>
            {keys.length === 0 ? <tr><td colSpan={8} className="p-4 text-center text-ink-500">No API keys.</td></tr> : keys.map((k) => (
              <tr key={k.id}>
                <td>{k.name}</td>
                <td className="mono">{k.prefix}…</td>
                <td className="mono">{(k.scopes ?? "ingest,read").split(",").filter(Boolean).join(" ")}</td>
                <td>{k.expires_at ? new Date(k.expires_at).toLocaleDateString("en-GB") : "never"}</td>
                <td>{new Date(k.created_at).toLocaleDateString("en-GB")}</td>
                <td>{k.last_used_at ? new Date(k.last_used_at).toLocaleString("en-GB") : "never"}</td>
                <td>{k.revoked_at ? <span className="chip chip-neutral">revoked</span> : <span className="chip chip-green">active</span>}</td>
                <td className="text-right">{k.revoked_at ? null : <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => revoke(k.id)}>Revoke</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function RetentionForm({ initialDays }: { initialDays: number }) {
  const [days, setDays] = useState(initialDays);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/retention", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ retentionDays: days }),
      }); 
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setMessage(res.ok ? "Retention policy saved." : data?.error?.message ?? "Failed to save");
    } catch {
      setMessage("Network error while saving retention policy. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-wrap items-end gap-2">
      <label className="w-40">
        <span className="label">Retention (days)</span>
        <input className="input" type="number" min={30} max={3650} value={days} onChange={(e) => setDays(Number(e.target.value))} />
      </label>
      <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : "Save policy"}</button>
      {message ? <p role="status" className="text-[0.74rem] text-ink-600">{message}</p> : null}
    </form>
  );
}
