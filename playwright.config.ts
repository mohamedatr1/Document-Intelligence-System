import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  // Generous: navigation alone can take ~85 s on a loaded dev machine.
  timeout: 600_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "test-results/playwright-report" }]],
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run db:migrate && npm run seed && npm run start -- -p 3100 -H 127.0.0.1",
    url: "http://127.0.0.1:3100/login",
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      // Deterministic/offline E2E against an isolated data dir, fresh per run.
      DOC_INTEL_DATA_DIR: "data/e2e-test",
      DOC_INTEL_EXTRACTION_PROVIDER: "heuristic",
      DOC_INTEL_ALLOW_INSECURE_LOOPBACK: "true",
      DOC_INTEL_COOKIE_SECURE: "false",
      DOC_INTEL_EMBEDDED_WORKER: "true",
    },
  },
});
