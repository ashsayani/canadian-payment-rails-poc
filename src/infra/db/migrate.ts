import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, getDb } from "./client";

async function main(): Promise<void> {
  const db = getDb();
  await migrate(db, {
    migrationsFolder: path.join(process.cwd(), "src/infra/db/migrations"),
  });
  await closeDb();
}

main().catch(async (error: unknown) => {
  console.error(error);
  await closeDb();
  process.exit(1);
});
