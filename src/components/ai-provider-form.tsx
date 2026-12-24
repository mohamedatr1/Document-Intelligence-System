"use client";

import { useState } from "react";

export type AiProviderSettingsView = {
  enabled: boolean;
  provider: "opencode-go" | "openai";
  model: string;
  baseUrl: string;
  timeoutMs: number;
  hasStoredApiKey: boolean;
  apiKeySource: "workspace" | "environment" | "none";
  hasEffectiveApiKey: boolean;
  effectiveProvider: string;
  effectiveModel: string;
  environmentProvider: string;
  environmentModels: Record<string, string>;
  defaultBaseUrls: Record<string, string>;
  providers: { key: "opencode-go" | "openai"; label: string; defaultModel: string; defaultBaseUrl: string; envKeyConfigured: boolean }[];
  updatedAt: string | null;
};

export function AiProviderForm({ initial }: { initial: AiProviderSettingsView }) {
  const [settings, setSettings] = useState(initial);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [provider, setProvider] = useState<"opencode-go" | "openai">(initial.provider);
  const [model, setModel] = useState(initial.model);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [timeoutMs, setTimeoutMs] = useState(String(initial.timeoutMs));
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selected = settings.providers.find((p) => p.key === provider) ?? settings.providers[0];

  function changeProvider(next: "opencode-go" | "openai") {
    setProvider(next);
    const option = settings.providers.find((p) => p.key === next);
    if (option) {
      setModel(option.defaultModel);
      setBaseUrl(option.defaultBaseUrl);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/ai", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enabled,
          provider,
          model,
          baseUrl,
          timeoutMs: Number(timeoutMs),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          clearApiKey,
        }),
      });
      const data = (await res.json().catch(() => null)) as { settings?: AiProviderSettingsView; error?: { message?: string } } | null;
      if (!res.ok || !data?.settings) {
        setError(data?.error?.message ?? "Could not save AI settings");
        return;
      }
      setSettings(data.settings);
      setEnabled(data.settings.enabled);
      setProvider(data.settings.provider);
      setModel(data.settings.model);
      setBaseUrl(data.settings.baseUrl);
      setTimeoutMs(String(data.settings.timeoutMs));
      setApiKey("");
      setClearApiKey(false);
      setMessage("AI extraction settings saved.");
    } catch {
      setError("Network error while saving AI settings. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ink-200 p-3">
        <div>
          <p className="text-[0.84rem] font-medium">AI extraction</p>
          <p className="text-[0.74rem] text-ink-500">When enabled, new uploads and reprocessed documents use the selected live provider. Disable to force the offline deterministic rule engine.</p>
        </div>
        <label className="flex items-center gap-2 text-[0.82rem] font-medium">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>{enabled ? "Enabled" : "Disabled"}</span>
        </label>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label>
          <span className="label">Provider</span>
          <select className="input" value={provider} onChange={(e) => changeProvider(e.target.value as "opencode-go" | "openai")} disabled={!enabled}>
            {settings.providers.map((p) => (
              <option key={p.key} value={p.key}>{p.label}{p.envKeyConfigured ? " (env key configured)" : ""}</option>
            ))}
          </select>
        </label>
        <label>
          <span className="label">Model</span>
          <input className="input mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder={selected?.defaultModel ?? "model"} maxLength={160} disabled={!enabled} />
          <span className="mt-1 block text-[0.68rem] text-ink-500">Default: <span className="mono">{selected?.defaultModel}</span></span>
        </label>
        <label className="md:col-span-2">
          <span className="label">Base URL</span>
          <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={selected?.defaultBaseUrl ?? "https://..."} maxLength={300} disabled={!enabled} />
        </label>
        <label>
          <span className="label">API key</span>
          <input className="input" type="password" value={apiKey} onChange={(e) => { setApiKey(e.target.value); if (e.target.value) setClearApiKey(false); }} placeholder={settings.hasStoredApiKey ? "Saved key present — enter a new key to replace" : settings.apiKeySource === "environment" ? "Using environment key — enter to override" : "Enter provider API key"} autoComplete="new-password" maxLength={512} disabled={!enabled || clearApiKey} />
        </label>
        <label>
          <span className="label">Timeout (ms)</span>
          <input className="input" type="number" min={5000} max={180000} step={1000} value={timeoutMs} onChange={(e) => setTimeoutMs(e.target.value)} disabled={!enabled} />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-[0.76rem] text-ink-600">
          <input type="checkbox" checked={clearApiKey} onChange={(e) => { setClearApiKey(e.target.checked); if (e.target.checked) setApiKey(""); }} disabled={!enabled || !settings.hasStoredApiKey} />
          <span>Clear saved workspace API key (fall back to environment key)</span>
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save AI settings"}</button>
      </div>

      {error ? <p role="alert" className="text-[0.76rem] text-danger">{error}</p> : null}
      {message ? <p role="status" className="text-[0.76rem] text-ink-600">{message}</p> : null}

      <dl className="space-y-1 rounded-md bg-ink-50 p-3 text-[0.76rem]">
        <div className="flex justify-between gap-4"><dt className="text-ink-500">Effective extraction</dt><dd className="font-medium">{settings.effectiveProvider}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-ink-500">Effective model</dt><dd className="mono">{settings.effectiveModel}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-ink-500">API key</dt><dd>{settings.hasStoredApiKey ? "workspace key saved" : settings.apiKeySource === "environment" ? "environment key" : "not configured"}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-ink-500">Environment default</dt><dd className="mono">{settings.environmentProvider}</dd></div>
        {settings.updatedAt ? <div className="flex justify-between gap-4"><dt className="text-ink-500">Last saved</dt><dd>{new Date(settings.updatedAt).toLocaleString("en-GB")}</dd></div> : null}
      </dl>
    </form>
  );
}
