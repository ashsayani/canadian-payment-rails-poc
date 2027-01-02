import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createMigrationPool } from "./client";
import * as schema from "./schema";

async function main(): Promise<void> {
  const pool = createMigrationPool();
  const db = drizzle(pool, { schema });
  try {
    await migrate(db, {
      migrationsFolder: path.join(process.cwd(), "src/infra/db/migrations"),
    });
  } finally {
    await pool.end();
  }
}

main().catch(async (error: unknown) => {
  console.error(error);
  process.exit(1);
});
