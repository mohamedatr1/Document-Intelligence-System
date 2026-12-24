import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(process.cwd(), "src") },
  },
  test: {
    environment: "node",
    fileParallelism: false,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 120_000,
    hookTimeout: 120_000,
    env: {
      DOC_INTEL_DATA_DIR: "data/test",
      DOC_INTEL_EMBEDDED_WORKER: "false",
      DOC_INTEL_DB: "test.db",
      NODE_ENV: "test",
      // Tests never call external providers; the live adapters are exercised only by
      // `npm run bench:run -- --provider=...` and `npm run provider:check`.
      DOC_INTEL_EXTRACTION_PROVIDER: "heuristic",
      DOC_INTEL_LIVE_MODEL_VERIFIED: "false",
      DOC_INTEL_OCR_LANGS: "eng+fra+ara",
      DOC_INTEL_BLOB_DRIVER: "local",
      DOC_INTEL_QUEUE_MODE: "inline",
      DOC_INTEL_QUOTA_DOCS_PER_MONTH: "10000",
      DOC_INTEL_QUOTA_STORAGE_MB: "10240",
      DOC_INTEL_QUOTA_MAX_MEMBERS: "1000",
    },
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/e2e/**"],
  },
});
