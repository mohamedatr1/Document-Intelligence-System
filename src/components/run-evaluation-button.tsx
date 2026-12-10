"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function RunEvaluationButton({ opencodeGoConfigured, opencodeGoModel, openaiConfigured }: { opencodeGoConfigured: boolean; opencodeGoModel: string; openaiConfigured: boolean }) {
  const router = useRouter();
  const [provider, setProvider] = useState("heuristic");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await fetch("/api/evaluation/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider }),
      });
      const data = (await res.json().catch(() => null)) as { evalRunId?: string; error?: { message?: string } } | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "Evaluation failed");
        return;
      }
      setDone(data?.evalRunId ?? null);
      router.refresh();
    } catch {
      setError("Network error while running the benchmark");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <select className="select w-auto" value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Extraction provider">
          <option value="heuristic">Deterministic rules (offline)</option>
          <option value="opencode-go" disabled={!opencodeGoConfigured}>OpenCode Go · {opencodeGoModel} {opencodeGoConfigured ? "" : "(not configured)"}</option>
          <option value="openai" disabled={!openaiConfigured}>OpenAI-compatible {openaiConfigured ? "" : "(not configured)"}</option>
        </select>
        <button type="button" className="btn btn-primary" onClick={run} disabled={busy}>
          {busy ? "Running benchmark…" : "Run benchmark"}
        </button>
      </div>
      {busy ? <p className="text-[0.7rem] text-ink-500">Executes the real pipeline on every synthetic case. This can take a few minutes with OCR.</p> : null}
      {error ? <p role="alert" className="max-w-sm text-right text-[0.72rem] text-danger">{error}</p> : null}
      {done ? <p role="status" className="text-[0.72rem] text-accent">Completed run {done}. Open it below.</p> : null}
    </div>
  );
}
