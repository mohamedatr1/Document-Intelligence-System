import path from "node:path";
import fs from "node:fs";

/**
 * Minimal .env loader for CLI scripts and workers. Next.js loads .env itself,
 * and pre-existing process.env values always win (tests set their own data dir).
 */
function loadLocalEnv(): void {
  if (process.env.VERCEL) return;
  const candidates = process.env.NODE_ENV === "test"
    ? [".env.test.local", ".env.local", ".env"]
    : [".env.local", ".env"];
  for (const filename of candidates) {
    try {
      const text = fs.readFileSync(path.join(/* turbopackIgnore: true */ process.cwd(), filename), "utf8");
      for (const line of text.split(/\r?\n/)) {
        const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
        if (!match) continue;
        const [, name, raw] = match;
        if (process.env[name] !== undefined) continue;
        let value = raw.trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        process.env[name] = value;
      }
    } catch {
      /* file not present */
    }
  }
}

loadLocalEnv();

function env(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

const root = process.cwd();
const dataDir = process.env.VERCEL
  ? "/tmp/docintel"
  : path.resolve(/* turbopackIgnore: true */ root, env("DOC_INTEL_DATA_DIR", "data"));

const opencodeGoConfig = {
  baseUrl: env("OPENCODE_GO_BASE_URL", "https://opencode.ai/inference/go/v1"),
  apiKey: process.env.OPENCODE_GO_API_KEY ?? "",
  model: env("OPENCODE_GO_MODEL", "deepseek-v4.1-flash"),
  timeoutMs: Number(env("OPENCODE_GO_TIMEOUT_MS", "60000")),
  // OpenCode Go requires a stable session id for routing and prompt caching.
  sessionHeader: env("OPENCODE_GO_SESSION_HEADER", "x-opencode-session"),
  userAgent: env("OPENCODE_GO_USER_AGENT", "document-intelligence-system/1.0"),
};

const openaiConfig = {
  baseUrl: env("OPENAI_BASE_URL", "https://api.openai.com/v1"),
  apiKey: process.env.OPENAI_API_KEY ?? "",
  model: env("OPENAI_MODEL", env("DOC_INTEL_MODEL", "gpt-4.1-mini")),
  timeoutMs: Number(env("OPENAI_TIMEOUT_MS", env("DOC_INTEL_MODEL_TIMEOUT_MS", "60000"))),
  sessionHeader: env("OPENAI_SESSION_HEADER", ""),
  userAgent: env("OPENAI_USER_AGENT", "document-intelligence-system/1.0"),
};

export const config = {
  appName: "Document Intelligence System",
  dataDir,
  dbPath: path.resolve(/* turbopackIgnore: true */ dataDir, env("DOC_INTEL_DB", "docintel.db")),
  blobDir: path.resolve(/* turbopackIgnore: true */ dataDir, "blobs"),
  quarantineDir: path.resolve(/* turbopackIgnore: true */ dataDir, "quarantine"),
  pageImageDir: path.resolve(/* turbopackIgnore: true */ dataDir, "page-images"),
  benchmarkDir: process.env.VERCEL
    ? path.resolve(/* turbopackIgnore: true */ dataDir, "benchmark-dataset")
    : path.resolve(/* turbopackIgnore: true */ root, "benchmark", "dataset"),
  benchmarkRunsDir: process.env.VERCEL
    ? path.resolve(/* turbopackIgnore: true */ dataDir, "benchmark-runs")
    : path.resolve(/* turbopackIgnore: true */ root, "benchmark", "runs"),
  maxUploadBytes: Number(env("DOC_INTEL_MAX_UPLOAD_MB", "25")) * 1024 * 1024,
  maxPdfPages: Number(env("DOC_INTEL_MAX_PDF_PAGES", "60")),
  maxOcrPages: Number(env("DOC_INTEL_MAX_OCR_PAGES", process.env.VERCEL ? "10" : "60")),
  maxTabularRows: Number(env("DOC_INTEL_MAX_TABULAR_ROWS", "2000")),
  maxTabularColumns: Number(env("DOC_INTEL_MAX_TABULAR_COLUMNS", "200")),
  ocrMaxPixels: 40_000_000,
  sessionTtlHours: Number(env("DOC_INTEL_SESSION_TTL_HOURS", "12")),
  sessionIdleMinutes: Number(env("DOC_INTEL_SESSION_IDLE_MINUTES", "30")),
  worker: {
    enabled: env("DOC_INTEL_EMBEDDED_WORKER", process.env.VERCEL ? "false" : "true") !== "false",
    pollMs: Number(env("DOC_INTEL_WORKER_POLL_MS", "1000")),
    leaseMs: Number(env("DOC_INTEL_WORKER_LEASE_MS", "60000")),
    heartbeatMs: Number(env("DOC_INTEL_WORKER_HEARTBEAT_MS", "10000")),
    maxAttempts: Number(env("DOC_INTEL_WORKER_MAX_ATTEMPTS", "3")),
  },
  rateLimits: {
    loginWindowMs: 15 * 60_000,
    loginMaxAttempts: 20,
    uploadMaxPerMinute: 60,
  },
  extraction: {
    provider: env("DOC_INTEL_EXTRACTION_PROVIDER", "heuristic"),
    opencodeGo: opencodeGoConfig,
    openai: openaiConfig,
  },
  security: {
    allowedMime: [
      "application/pdf",
      "image/png",
      "image/jpeg",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
      "application/csv",
      "application/vnd.ms-excel",
      "text/tab-separated-values",
      "text/plain",
      "text/markdown",
      "application/json",
      "application/octet-stream",
    ],
    maxPerOrgPendingDocs: 500,
    encryptionKey: env("DOC_INTEL_ENCRYPTION_KEY", ""),
    approvalSigningKey: env("DOC_INTEL_APPROVAL_SIGNING_KEY", ""),
    mfaRequiredForAdmins: env("DOC_INTEL_REQUIRE_MFA_FOR_ADMINS", "false") === "true",
    allowMfaSkip: env("DOC_INTEL_ALLOW_MFA_SKIP", "false") === "true",
    mfaSkipHours: Math.min(168, Math.max(1, Number(env("DOC_INTEL_MFA_SKIP_HOURS", "24")) || 24)),
    // Secure by default in production; explicitly false only for local HTTP development.
    cookieSecure: process.env.DOC_INTEL_COOKIE_SECURE === undefined
      ? process.env.NODE_ENV === "production"
      : process.env.DOC_INTEL_COOKIE_SECURE === "true",
    trustedProxyHops: Number(env("DOC_INTEL_TRUSTED_PROXY_HOPS", "0")),
    publicOrigins: env("DOC_INTEL_PUBLIC_ORIGIN", "")
      .split(",")
      .map((value) => value.trim().replace(/\/$/, ""))
      .filter(Boolean),
    maxBatchBytes: Number(env("DOC_INTEL_MAX_BATCH_MB", "100")) * 1024 * 1024,
    allowInsecureLoopback: env("DOC_INTEL_ALLOW_INSECURE_LOOPBACK", "false") === "true",
  },
  quotas: {
    maxDocumentsPerMonth: Math.max(1, Number(env("DOC_INTEL_QUOTA_DOCS_PER_MONTH", "500")) || 500),
    maxStorageBytes: Math.max(1, Number(env("DOC_INTEL_QUOTA_STORAGE_MB", "2048")) || 2048) * 1024 * 1024,
    maxMembers: Math.max(1, Number(env("DOC_INTEL_QUOTA_MAX_MEMBERS", "20")) || 20),
  },
  buildId: env("DOC_INTEL_BUILD_ID", "1.0.0"),
} as const;

export function ensureDataDirs(): void {
  for (const dir of [config.dataDir, config.blobDir, config.quarantineDir, config.pageImageDir, config.benchmarkRunsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export type LiveProviderKey = "opencode-go" | "openai";

export const LIVE_PROVIDER_CONFIG: Record<LiveProviderKey, { baseUrl: string; apiKey: string; model: string; timeoutMs: number; sessionHeader: string; userAgent: string }> = {
  "opencode-go": opencodeGoConfig,
  openai: openaiConfig,
};

export function providerStatus() {
  const active = config.extraction.provider;
  const configuredProviders = (Object.entries(LIVE_PROVIDER_CONFIG) as [LiveProviderKey, { apiKey: string }][])
    .filter(([, settings]) => Boolean(settings.apiKey))
    .map(([key]) => key);

  const selectedLiveKey: LiveProviderKey | null = active === "opencode-go" || active === "openai"
    ? active
    : configuredProviders.includes("opencode-go")
      ? "opencode-go"
      : configuredProviders.includes("openai")
        ? "openai"
        : null;

  const live = selectedLiveKey ? LIVE_PROVIDER_CONFIG[selectedLiveKey] : null;
  let host = "";
  try {
    host = new URL(live?.baseUrl ?? "").host;
  } catch {
    host = live?.baseUrl ?? "";
  }

  const activeModel = active === "heuristic"
    ? "heuristic-rules-v1"
    : (LIVE_PROVIDER_CONFIG[active as LiveProviderKey]?.model ?? "unknown");

  return {
    activeProvider: active,
    activeModel,
    liveProvider: selectedLiveKey,
    configuredLiveProviders: configuredProviders,
    liveModel: live?.model ?? opencodeGoConfig.model,
    liveBaseUrlHost: host,
    liveModelConfigured: Boolean(live?.apiKey),
    liveModelTested: process.env.DOC_INTEL_LIVE_MODEL_VERIFIED === "true",
    providerCheckCommand: "npm run provider:check",
    note: live
      ? process.env.DOC_INTEL_LIVE_MODEL_VERIFIED === "true"
        ? `${selectedLiveKey} is active at ${host} (${live.model}). A live evaluation has been executed; see Evaluation for measured accuracy, evidence support and latency.`
        : `${selectedLiveKey} is configured at ${host} (${live.model}). Live behaviour is only verified after a successful provider check and a live evaluation; run npm run provider:check first.`
      : "No live provider key configured. The default extractor is a deterministic local rule engine; the OpenAI-compatible adapters are implemented but unverified in this environment.",
  };
}
