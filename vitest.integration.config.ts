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
      SIM_INTERAC_AUTODEPOSIT_DELAY_MS: process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS ?? "0",
      SIM_INTERAC_EXPIRY_MS: process.env.SIM_INTERAC_EXPIRY_MS ?? "0",
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
