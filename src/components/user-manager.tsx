"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: string;
  is_active: number;
  must_change_password: number;
  totp_confirmed_at?: string | null;
  created_at: string;
};

const ROLES = ["owner", "admin", "reviewer", "viewer"] as const;

export function UserManager({ initialUsers, currentUserId }: { initialUsers: UserRow[]; currentUserId: string }) {
  const router = useRouter();
  const [users, setUsers] = useState<UserRow[]>(initialUsers);
  const [form, setForm] = useState({ name: "", email: "", role: "viewer" as (typeof ROLES)[number], password: "" });
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy("create");
    setError(null);
    setTemporaryPassword(null);
    try {
      const res = await fetch("/api/settings/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, password: form.password || undefined }),
      });
      const data = (await res.json().catch(() => null)) as { id?: string; email?: string; name?: string; role?: string; temporaryPassword?: string; error?: { message?: string } } | null;
      if (!res.ok || !data?.id) {
        setError(data?.error?.message ?? "Could not create user");
        return;
      }
      setUsers((prev) => [{
        id: data!.id!,
        email: data!.email ?? form.email,
        name: data!.name ?? form.name,
        role: data!.role ?? form.role,
        is_active: 1,
        must_change_password: 1,
        created_at: new Date().toISOString(),
      }, ...prev]);
      if (data!.temporaryPassword) setTemporaryPassword(data!.temporaryPassword);
      setForm({ name: "", email: "", role: "viewer", password: "" });
      router.refresh();
    } catch {
      setError("Network error while creating user");
    } finally {
      setBusy(null);
    }
  }

  async function patch(user: UserRow, body: Record<string, unknown>, label: string) {
    setBusy(`${label}:${user.id}`);
    setError(null);
    try {
      const res = await fetch(`/api/settings/users/${user.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "Update failed");
        return;
      }
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, ...body } as UserRow : u)));
      router.refresh();
    } catch {
      setError("Network error while updating user");
    } finally {
      setBusy(null);
    }
  }

  async function reset(user: UserRow) {
    setBusy(`reset:${user.id}`);
    setError(null);
    setTemporaryPassword(null);
    try {
      const res = await fetch(`/api/settings/users/${user.id}/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => null)) as { temporaryPassword?: string; error?: { message?: string } } | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "Password reset failed");
        return;
      }
      setTemporaryPassword(data?.temporaryPassword ?? null);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, must_change_password: 1 } : u)));
    } catch {
      setError("Network error while resetting password");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <form onSubmit={create} className="grid gap-3 md:grid-cols-[1fr_1.4fr_1fr_1.2fr_auto]">
        <label className="block">
          <span className="label">Full name</span>
          <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} />
        </label>
        <label className="block">
          <span className="label">Email</span>
          <input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required maxLength={254} />
        </label>
        <label className="block">
          <span className="label">Role</span>
          <select className="select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as (typeof ROLES)[number] })}>
            {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="label">Password (optional)</span>
          <input className="input" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="Leave blank to generate" minLength={12} autoComplete="new-password" />
        </label>
        <div className="flex items-end">
          <button className="btn btn-primary" type="submit" disabled={busy !== null}>{busy === "create" ? "Creating…" : "Add user"}</button>
        </div>
      </form>

      {error ? <p role="alert" className="mt-3 rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}
      {temporaryPassword ? (
        <div className="mt-3 rounded-md border border-[#eed7ac] bg-warn-soft p-3" role="alert">
          <p className="text-[0.78rem] font-semibold text-warn">Temporary password — share it securely now; it is shown only once and must be changed at first sign-in.</p>
          <code className="mono mt-1 block break-all rounded bg-white px-2 py-1">{temporaryPassword}</code>
        </div>
      ) : null}

      <div className="mt-4 overflow-x-auto">
        <table className="table">
          <thead><tr><th>Member</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            {users.map((user) => {
              const isSelf = user.id === currentUserId;
              return (
                <tr key={user.id}>
                  <td>
                    <span className="font-medium">{user.name}</span>
                    <p className="text-[0.7rem] text-ink-400">{user.email}{isSelf ? " · you" : ""}{user.must_change_password ? " · password rotation pending" : ""}{user.totp_confirmed_at ? " · MFA on" : ""}</p>
                  </td>
                  <td>
                    <select
                      className="select w-auto"
                      value={user.role}
                      disabled={busy !== null || isSelf}
                      onChange={(e) => patch(user, { role: e.target.value }, "role")}
                      aria-label={`Role for ${user.email}`}
                    >
                      {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
                    </select>
                  </td>
                  <td>
                    {user.is_active ? <span className="chip chip-green">active</span> : <span className="chip chip-neutral">disabled</span>}
                  </td>
                  <td>
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => reset(user)}>
                        {busy === `reset:${user.id}` ? "Resetting…" : "Reset password"}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${user.is_active ? "btn-danger" : ""}`}
                        disabled={busy !== null || isSelf}
                        onClick={() => patch(user, { isActive: user.is_active !== 1 }, "active")}
                      >
                        {user.is_active ? "Disable" : "Enable"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[0.72rem] text-ink-500">Disabling a user revokes all sessions immediately. Password resets force a change at next sign-in.</p>
    </div>
  );
}
