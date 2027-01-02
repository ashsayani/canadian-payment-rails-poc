import { migrate } from "drizzle-orm/node-postgres/migrator";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import { closeDb, getDb, getPool } from "@/infra/db/client";
import { seedDatabase } from "@/infra/db/seed";
import { startWebhookTestServer } from "./http-server";

let webhookServer: { origin: string; close: () => Promise<void> } | undefined;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for integration tests");
  }

  const pool = getPool();
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("CREATE SCHEMA public");
  await pool.query("GRANT ALL ON SCHEMA public TO CURRENT_USER");
  await pool.query("GRANT ALL ON SCHEMA public TO public");

  await migrate(getDb(), {
    migrationsFolder: path.join(process.cwd(), "src/infra/db/migrations"),
  });
  await seedDatabase();
  webhookServer = await startWebhookTestServer();
});

afterAll(async () => {
  await webhookServer?.close();
  await closeDb();
});
