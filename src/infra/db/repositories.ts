import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { assertCad } from "../../domain/money";
import {
  buildLedgerTransaction,
  type LedgerTransactionDraft,
  type PostedLedgerEntry,
} from "../../domain/ledger";
import type {
  AccountRecord,
  AccountRepository,
  LedgerListFilters,
  LedgerRepository,
  LedgerTransactionRecord,
} from "../../services/ports";
import type { Database } from "./client";
import { newId } from "./ids";
import { accounts, ledgerEntries, ledgerTransactions } from "./schema";

function toAccount(row: typeof accounts.$inferSelect): AccountRecord {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as AccountRecord["kind"],
    normalBalance: row.normalBalance as AccountRecord["normalBalance"],
    currency: assertCad(row.currency),
    createdAt: row.createdAt,
  };
}

function toEntry(row: typeof ledgerEntries.$inferSelect): PostedLedgerEntry {
  return {
    id: row.id,
    ledgerTransactionId: row.ledgerTransactionId,
    accountId: row.accountId,
    direction: row.direction as PostedLedgerEntry["direction"],
    layer: row.layer as PostedLedgerEntry["layer"],
    amountCents: row.amountCents,
    currency: assertCad(row.currency),
  };
}

export class DrizzleAccountRepository implements AccountRepository {
  constructor(private readonly db: Database) {}

  async listCustomerAccounts(): Promise<AccountRecord[]> {
    const rows = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.kind, "customer"))
      .orderBy(asc(accounts.id));
    return rows.map(toAccount);
  }

  async getById(id: string): Promise<AccountRecord | null> {
    const rows = await this.db.select().from(accounts).where(eq(accounts.id, id)).limit(1);
    const row = rows[0];
    return row ? toAccount(row) : null;
  }
}

export class DrizzleLedgerRepository implements LedgerRepository {
  constructor(private readonly db: Database) {}

  async postTransaction(draft: LedgerTransactionDraft): Promise<LedgerTransactionRecord> {
    const validated = buildLedgerTransaction(draft);
    const transactionId = newId("ltx");
    const createdAt = new Date();
    const entryRows = validated.entries.map((entry) => ({
      id: newId("le"),
      ledgerTransactionId: transactionId,
      accountId: entry.accountId,
      direction: entry.direction,
      layer: entry.layer,
      amountCents: entry.amountCents,
      currency: entry.currency,
      createdAt,
    }));

    await this.db.transaction(async (tx) => {
      await tx.insert(ledgerTransactions).values({
        id: transactionId,
        transferId: validated.transferId,
        kind: validated.kind,
        description: validated.description,
        createdAt,
      });
      await tx.insert(ledgerEntries).values(entryRows);
    });

    return {
      id: transactionId,
      transferId: validated.transferId,
      kind: validated.kind,
      description: validated.description,
      createdAt,
      entries: entryRows.map((row) => toEntry(row)),
    };
  }

  async listEntriesForAccounts(accountIds: string[]): Promise<PostedLedgerEntry[]> {
    if (accountIds.length === 0) {
      return [];
    }
    const rows = await this.db
      .select()
      .from(ledgerEntries)
      .where(inArray(ledgerEntries.accountId, accountIds));
    return rows.map(toEntry);
  }

  async listTransactions(filters: LedgerListFilters = {}): Promise<LedgerTransactionRecord[]> {
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const conditions = [];

    if (filters.transferId) {
      conditions.push(eq(ledgerTransactions.transferId, filters.transferId));
    }

    if (filters.accountId) {
      const matching = await this.db
        .selectDistinct({ id: ledgerEntries.ledgerTransactionId })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.accountId, filters.accountId));
      const ids = matching.map((row) => row.id);
      if (ids.length === 0) {
        return [];
      }
      conditions.push(inArray(ledgerTransactions.id, ids));
    }

    if (filters.cursor) {
      const cursorRows = await this.db
        .select()
        .from(ledgerTransactions)
        .where(eq(ledgerTransactions.id, filters.cursor))
        .limit(1);
      const cursor = cursorRows[0];
      if (cursor) {
        conditions.push(
          or(
            lt(ledgerTransactions.createdAt, cursor.createdAt),
            and(eq(ledgerTransactions.createdAt, cursor.createdAt), lt(ledgerTransactions.id, cursor.id)),
          ),
        );
      }
    }

    const transactions = await this.db
      .select()
      .from(ledgerTransactions)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(ledgerTransactions.createdAt), desc(ledgerTransactions.id))
      .limit(limit);

    if (transactions.length === 0) {
      return [];
    }

    const entries = await this.db
      .select()
      .from(ledgerEntries)
      .where(
        inArray(
          ledgerEntries.ledgerTransactionId,
          transactions.map((transaction) => transaction.id),
        ),
      )
      .orderBy(asc(ledgerEntries.id));

    return transactions.map((transaction) => ({
      id: transaction.id,
      transferId: transaction.transferId,
      kind: transaction.kind,
      description: transaction.description,
      createdAt: transaction.createdAt,
      entries: entries.filter((entry) => entry.ledgerTransactionId === transaction.id).map(toEntry),
    }));
  }

  async countTransactions(): Promise<number> {
    const rows = await this.db.select({ count: sql<number>`count(*)::int` }).from(ledgerTransactions);
    return rows[0]?.count ?? 0;
  }

  async countEntries(): Promise<number> {
    const rows = await this.db.select({ count: sql<number>`count(*)::int` }).from(ledgerEntries);
    return rows[0]?.count ?? 0;
  }
}
