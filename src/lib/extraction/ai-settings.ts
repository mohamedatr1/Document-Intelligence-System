import { config } from "../config";
import { one, run } from "../db/client";
import { errors } from "../errors";
import { decryptBytes, encryptBytes } from "../security/encryption";
import { nowIso, safeJsonParse } from "../util";
import type { ProviderRuntimeConfig } from "./types";

export type AiProviderKey = "heuristic" | "opencode-go" | "openai";
export type LiveProviderKey = "opencode-go" | "openai";

const AI_PROVIDER_KEYS: AiProviderKey[] = ["heuristic", "opencode-go", "openai"];
const LIVE_PROVIDERS: LiveProviderKey[] = ["opencode-go", "openai"];
const SETTINGS_KEY = "ai_extraction";

type StoredAiSettings = {
  enabled?: boolean;
  provider?: AiProviderKey;
  model?: string;
  baseUrl?: string;
  apiKeyEncrypted?: string;
  timeoutMs?: number;
  updatedAt?: string;
  updatedBy?: string;
};

export type AiSettingsInput = {
  enabled?: boolean;
  provider?: string;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  timeoutMs?: number;
};

export type ResolvedAiSettings = {
  provider: AiProviderKey;
  model: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  sessionHeader: string;
  userAgent: string;
  enabled: boolean;
  source: "workspace" | "environment";
  apiKeySource: "workspace" | "environment" | "none";
};

function envDefaults(provider: LiveProviderKey): ProviderRuntimeConfig {
  const source = provider === "opencode-go" ? config.extraction.opencodeGo : config.extraction.openai;
  return {
    baseUrl: source.baseUrl,
    apiKey: source.apiKey,
    model: source.model,
    timeoutMs: source.timeoutMs,
    sessionHeader: source.sessionHeader,
    userAgent: source.userAgent,
  };
}

function normalizeProvider(value: unknown): AiProviderKey | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  return (AI_PROVIDER_KEYS as string[]).includes(key) ? (key as AiProviderKey) : null;
}

function envActiveProvider(): AiProviderKey {
  return normalizeProvider(config.extraction.provider) ?? "heuristic";
}

async function loadStored(orgId: string): Promise<StoredAiSettings | null> {
  const row = await one<{ value_json: string }>(
    "SELECT value_json FROM org_settings WHERE org_id = ? AND key = ?",
    orgId, SETTINGS_KEY,
  );
  if (!row) return null;
  const parsed = safeJsonParse<StoredAiSettings | null>(row.value_json, null);
  if (!parsed || typeof parsed !== "object") return null;
  const provider = normalizeProvider(parsed.provider);
  return { ...parsed, provider: provider ?? undefined };
}

function encryptApiKey(apiKey: string): string {
  const secret = config.security.encryptionKey;
  if (!secret) throw errors.validation("DOC_INTEL_ENCRYPTION_KEY must be configured before saving a provider API key");
  return encryptBytes(Buffer.from(apiKey, "utf8"), secret).toString("base64");
}

function decryptApiKey(encrypted: string | undefined): string {
  if (!encrypted) return "";
  const secret = config.security.encryptionKey;
  if (!secret) return "";
  try {
    return decryptBytes(Buffer.from(encrypted, "base64"), secret).toString("utf8");
  } catch {
    return "";
  }
}

function validateBaseUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw errors.validation("Base URL must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw errors.validation("Base URL must use http or https");
  }
  return trimmed.replace(/\/$/, "");
}

export async function resolveAiSettings(orgId: string, overrideProvider?: AiProviderKey): Promise<ResolvedAiSettings> {
  const stored = await loadStored(orgId);
  const envProvider = envActiveProvider();
  const storedEnabled = stored ? (stored.enabled ?? stored.provider !== "heuristic") : undefined;
  const effectiveProvider: AiProviderKey = overrideProvider
    ? overrideProvider
    : stored
      ? (storedEnabled ? (stored.provider ?? (envProvider === "heuristic" ? "opencode-go" : envProvider)) : "heuristic")
      : envProvider;

  if (effectiveProvider === "heuristic") {
    return {
      provider: "heuristic",
      model: "heuristic-rules-v1",
      baseUrl: "",
      apiKey: "",
      timeoutMs: 0,
      sessionHeader: "",
      userAgent: "",
      enabled: false,
      source: stored ? "workspace" : "environment",
      apiKeySource: "none",
    };
  }

  const defaults = envDefaults(effectiveProvider);
  const useStored = Boolean(stored && stored.provider === effectiveProvider);
  const storedKey = useStored ? decryptApiKey(stored?.apiKeyEncrypted) : "";
  const apiKey = storedKey || defaults.apiKey;
  return {
    provider: effectiveProvider,
    model: (useStored ? stored?.model?.trim() : "") || defaults.model,
    baseUrl: (useStored ? stored?.baseUrl?.trim() : "") || defaults.baseUrl,
    apiKey,
    timeoutMs: (useStored ? stored?.timeoutMs : undefined) ?? defaults.timeoutMs,
    sessionHeader: defaults.sessionHeader,
    userAgent: defaults.userAgent,
    enabled: true,
    source: useStored ? "workspace" : "environment",
    apiKeySource: storedKey ? "workspace" : defaults.apiKey ? "environment" : "none",
  };
}

export async function resolveDefaultProviderKey(orgId: string): Promise<AiProviderKey> {
  const resolved = await resolveAiSettings(orgId);
  return resolved.provider;
}

export async function resolveProviderRuntime(
  orgId: string,
  providerKey: AiProviderKey,
): Promise<{ providerKey: AiProviderKey; model: string; providerConfig?: ProviderRuntimeConfig }> {
  const resolved = await resolveAiSettings(orgId, providerKey);
  if (resolved.provider === "heuristic") {
    return { providerKey: "heuristic", model: "heuristic-rules-v1" };
  }
  return {
    providerKey: resolved.provider,
    model: resolved.model,
    providerConfig: {
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      model: resolved.model,
      timeoutMs: resolved.timeoutMs,
      sessionHeader: resolved.sessionHeader,
      userAgent: resolved.userAgent,
    },
  };
}

export async function getAiSettingsView(orgId: string) {
  const stored = await loadStored(orgId);
  const envProvider = envActiveProvider();
  const selectedProvider: LiveProviderKey =
    stored?.provider === "opencode-go" || stored?.provider === "openai"
      ? stored.provider
      : envProvider === "openai"
        ? "openai"
        : "opencode-go";
  const enabled = stored ? (stored.enabled ?? stored.provider !== "heuristic") : envProvider !== "heuristic";
  const defaults = envDefaults(selectedProvider);
  const storedKey = decryptApiKey(stored?.apiKeyEncrypted);
  const hasStoredApiKey = Boolean(stored?.apiKeyEncrypted);
  const effectiveApiKey = storedKey || defaults.apiKey;
  const apiKeySource: "workspace" | "environment" | "none" = hasStoredApiKey ? "workspace" : defaults.apiKey ? "environment" : "none";
  const resolved = await resolveAiSettings(orgId);
  return {
    enabled,
    provider: selectedProvider,
    model: stored?.model?.trim() || defaults.model,
    baseUrl: stored?.baseUrl?.trim() || defaults.baseUrl,
    timeoutMs: stored?.timeoutMs ?? defaults.timeoutMs,
    hasStoredApiKey,
    apiKeySource,
    hasEffectiveApiKey: Boolean(effectiveApiKey),
    effectiveProvider: resolved.provider,
    effectiveModel: resolved.model,
    environmentProvider: envProvider,
    environmentModels: {
      "opencode-go": envDefaults("opencode-go").model,
      openai: envDefaults("openai").model,
    },
    defaultBaseUrls: {
      "opencode-go": envDefaults("opencode-go").baseUrl,
      openai: envDefaults("openai").baseUrl,
    },
    providers: LIVE_PROVIDERS.map((key) => ({
      key,
      label: key === "opencode-go" ? "OpenCode Go" : "OpenAI-compatible",
      defaultModel: envDefaults(key).model,
      defaultBaseUrl: envDefaults(key).baseUrl,
      envKeyConfigured: Boolean(envDefaults(key).apiKey),
    })),
    updatedAt: stored?.updatedAt ?? null,
  };
}

export async function saveAiSettings(input: {
  orgId: string;
  userId: string;
  settings: AiSettingsInput;
}) {
  const body = input.settings;
  const existing = await loadStored(input.orgId);
  const provider = body.provider === undefined
    ? (existing?.provider && existing.provider !== "heuristic" ? existing.provider : "opencode-go")
    : normalizeProvider(body.provider);
  if (!provider || provider === "heuristic") {
    throw errors.validation("Choose a live provider (opencode-go or openai) for AI extraction");
  }
  const enabled = body.enabled === undefined
    ? (existing?.enabled ?? true)
    : Boolean(body.enabled);
  const model = body.model === undefined ? (existing?.model ?? "") : body.model.trim().slice(0, 160);
  const baseUrl = body.baseUrl === undefined ? (existing?.baseUrl ?? "") : validateBaseUrl(body.baseUrl);
  if (body.timeoutMs !== undefined) {
    const ms = Number(body.timeoutMs);
    if (!Number.isFinite(ms) || ms < 5_000 || ms > 180_000) {
      throw errors.validation("Timeout must be between 5000 and 180000 ms");
    }
  }
  const timeoutMs = body.timeoutMs === undefined ? existing?.timeoutMs : Math.round(Number(body.timeoutMs));
  let apiKeyEncrypted = existing?.apiKeyEncrypted;
  if (body.clearApiKey) apiKeyEncrypted = undefined;
  const newKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (newKey) {
    if (newKey.length > 512) throw errors.validation("API key is too long");
    apiKeyEncrypted = encryptApiKey(newKey);
  }
  const record: StoredAiSettings = {
    enabled,
    provider,
    ...(model ? { model } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(apiKeyEncrypted ? { apiKeyEncrypted } : {}),
    updatedAt: nowIso(),
    updatedBy: input.userId,
  };
  await run(
    `INSERT INTO org_settings (org_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(org_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    input.orgId, SETTINGS_KEY, JSON.stringify(record), record.updatedAt,
  );
  return getAiSettingsView(input.orgId);
}
