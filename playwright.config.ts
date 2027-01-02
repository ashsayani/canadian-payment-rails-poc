import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:3000",
  },
  webServer: {
    command: "npm run start",
    url: "http://127.0.0.1:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      ...process.env,
      DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://rails:rails@localhost:5432/rails",
      RAIL_WEBHOOK_SECRET: process.env.RAIL_WEBHOOK_SECRET ?? "test-rail-webhook-secret",
      CRON_SECRET: process.env.CRON_SECRET ?? "test-cron-secret",
      DEMO_CONTROLS_ENABLED: process.env.DEMO_CONTROLS_ENABLED ?? "true",
      WEBHOOK_BASE_URL: process.env.WEBHOOK_BASE_URL ?? "http://127.0.0.1:3000",
      SIM_EFT_SETTLE_DELAY_MS: process.env.SIM_EFT_SETTLE_DELAY_MS ?? "0",
      SIM_INTERAC_AUTODEPOSIT_DELAY_MS: process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS ?? "0",
      SIM_INTERAC_EXPIRY_MS: process.env.SIM_INTERAC_EXPIRY_MS ?? "0",
    },
  },
});
