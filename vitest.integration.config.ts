import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
    setupFiles: ["tests/integration/setup.ts"],
    env: {
      DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://rails:rails@localhost:5432/rails",
      RAIL_WEBHOOK_SECRET: process.env.RAIL_WEBHOOK_SECRET ?? "test-rail-webhook-secret",
      CRON_SECRET: process.env.CRON_SECRET ?? "test-cron-secret",
      DEMO_CONTROLS_ENABLED: process.env.DEMO_CONTROLS_ENABLED ?? "true",
      // Keep leftover pending transfers from auto-settling when a later test
      // calls deliverDue. Tests that need auto-fire set these to 0 themselves.
      SIM_EFT_SETTLE_DELAY_MS: "60000",
      SIM_INTERAC_AUTODEPOSIT_DELAY_MS: "60000",
      SIM_INTERAC_EXPIRY_MS: "60000",
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
