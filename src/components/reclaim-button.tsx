"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function ReclaimButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/queue/reclaim", { method: "POST" });
      const data = (await res.json().catch(() => null)) as { reclaimed?: number; error?: { message?: string } } | null;
      setMessage(res.ok ? `Reclaimed ${data?.reclaimed ?? 0} expired lease(s).` : data?.error?.message ?? "Failed");
      router.refresh();
    } catch {
      setMessage("Network error while recovering leases. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <button type="button" className="btn btn-sm" disabled={busy} onClick={run}>{busy ? "Scanning…" : "Recover stale leases"}</button>
      {message ? <span role="status" className="text-[0.72rem] text-ink-500">{message}</span> : null}
    </div>
  );
}
