import { eq } from "drizzle-orm";
import { SYSTEM_ACCOUNT_IDS, buildOpeningTransaction } from "../../domain/ledger";
import { closeDb, getDb } from "./client";
import { accounts, ledgerEntries, ledgerTransactions } from "./schema";

const SYSTEM_ACCOUNTS = [
  {
    id: SYSTEM_ACCOUNT_IDS.eftClearing,
    name: "EFT clearing",
    kind: "system",
    normalBalance: "credit",
  },
  {
    id: SYSTEM_ACCOUNT_IDS.interacClearing,
    name: "Interac clearing",
    kind: "system",
    normalBalance: "credit",
  },
  {
    id: SYSTEM_ACCOUNT_IDS.openingEquity,
    name: "Opening equity",
    kind: "system",
    normalBalance: "credit",
  },
] as const;

const CUSTOMER_ACCOUNTS = [
  { id: "acct_operating", name: "Operating", openingCents: 10_000 },
  { id: "acct_payroll", name: "Payroll", openingCents: 250_000 },
  { id: "acct_reserve", name: "Reserve", openingCents: 75_000 },
] as const;

export async function seedDatabase(): Promise<void> {
  const db = getDb();
  const createdAt = new Date("2026-12-26T21:00:00.000Z");

  for (const account of SYSTEM_ACCOUNTS) {
    await db
      .insert(accounts)
      .values({
        id: account.id,
        name: account.name,
        kind: account.kind,
        normalBalance: account.normalBalance,
        currency: "CAD",
        createdAt,
      })
      .onConflictDoNothing();
  }

  for (const account of CUSTOMER_ACCOUNTS) {
    await db
      .insert(accounts)
      .values({
        id: account.id,
        name: account.name,
        kind: "customer",
        normalBalance: "credit",
        currency: "CAD",
        createdAt,
      })
      .onConflictDoNothing();

    const openingId = `ltx_opening_${account.id}`;
    const existing = await db
      .select({ id: ledgerTransactions.id })
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.id, openingId))
      .limit(1);

    if (existing[0]) {
      continue;
    }

    const draft = buildOpeningTransaction({
      customerAccountId: account.id,
      amountCents: account.openingCents,
    });

    await db.transaction(async (tx) => {
      await tx.insert(ledgerTransactions).values({
        id: openingId,
        transferId: draft.transferId,
        kind: draft.kind,
        description: draft.description,
        createdAt,
      });
      await tx.insert(ledgerEntries).values(
        draft.entries.map((entry, index) => ({
          id: `le_opening_${account.id}_${index + 1}`,
          ledgerTransactionId: openingId,
          accountId: entry.accountId,
          direction: entry.direction,
          layer: entry.layer,
          amountCents: entry.amountCents,
          currency: entry.currency,
          createdAt,
        })),
      );
    });
  }
}

async function main(): Promise<void> {
  await seedDatabase();
  await closeDb();
}

const isDirectRun = process.argv[1]?.includes("seed.ts") || process.argv[1]?.includes("seed.js");
if (isDirectRun) {
  main().catch(async (error: unknown) => {
    console.error(error);
    await closeDb();
    process.exit(1);
  });
}
