import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  AccountNotFoundError,
  InsufficientFundsError,
  TransferNotFoundError,
  TransferNotPendingError,
  ValidationFailedError,
} from "../../domain/errors";
import { assertCad } from "../../domain/money";
import {
  buildLedgerTransaction,
  deriveAccountBalances,
  type LedgerTransactionDraft,
  type PostedLedgerEntry,
} from "../../domain/ledger";
import type {
  AccountRecord,
  AccountRepository,
  IdempotencyRecord,
  IdempotencyRepository,
  LedgerListFilters,
  LedgerRepository,
  LedgerTransactionRecord,
  LockedOutcomeApply,
  LockedTransferCancel,
  LockedTransferFail,
  LockedTransferPost,
  TransferPatch,
  TransferPostingRepository,
  TransferRecord,
  TransferRepository,
} from "../../services/ports";
import type { Database } from "./client";
import { newId } from "./ids";
import { accounts, idempotencyKeys, ledgerEntries, ledgerTransactions, transfers } from "./schema";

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

function toTransfer(row: typeof transfers.$inferSelect): TransferRecord {
  return {
    id: row.id,
    rail: row.rail as TransferRecord["rail"],
    direction: row.direction as TransferRecord["direction"],
    amountCents: row.amountCents,
    currency: assertCad(row.currency),
    sourceAccountId: row.sourceAccountId,
    destinationAccountId: row.destinationAccountId,
    counterpartyName: row.counterpartyName,
    counterpartyRouting: row.counterpartyRouting,
    counterpartyAccount: row.counterpartyAccount,
    counterpartyEmail: row.counterpartyEmail,
    counterpartyPhone: row.counterpartyPhone,
    cpaTransactionCode: row.cpaTransactionCode,
    interacDeliveryMode: row.interacDeliveryMode,
    status: row.status as TransferRecord["status"],
    returnCode: row.returnCode,
    railReference: row.railReference,
    failureReason: row.failureReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class DrizzleTransferRepository implements TransferRepository {
  constructor(private readonly db: Database) {}

  async insert(transfer: TransferRecord): Promise<TransferRecord> {
    await this.db.insert(transfers).values({
      id: transfer.id,
      rail: transfer.rail,
      direction: transfer.direction,
      amountCents: transfer.amountCents,
      currency: transfer.currency,
      sourceAccountId: transfer.sourceAccountId,
      destinationAccountId: transfer.destinationAccountId,
      counterpartyName: transfer.counterpartyName,
      counterpartyRouting: transfer.counterpartyRouting,
      counterpartyAccount: transfer.counterpartyAccount,
      counterpartyEmail: transfer.counterpartyEmail,
      counterpartyPhone: transfer.counterpartyPhone,
      cpaTransactionCode: transfer.cpaTransactionCode,
      interacDeliveryMode: transfer.interacDeliveryMode,
      status: transfer.status,
      returnCode: transfer.returnCode,
      railReference: transfer.railReference,
      failureReason: transfer.failureReason,
      createdAt: transfer.createdAt,
      updatedAt: transfer.updatedAt,
    });
    return transfer;
  }

  async update(id: string, patch: TransferPatch): Promise<TransferRecord> {
    const values: {
      updatedAt: Date;
      status?: TransferRecord["status"];
      railReference?: string | null;
      failureReason?: string | null;
      returnCode?: string | null;
    } = { updatedAt: patch.updatedAt };
    if (patch.status !== undefined) {
      values.status = patch.status;
    }
    if (patch.railReference !== undefined) {
      values.railReference = patch.railReference;
    }
    if (patch.failureReason !== undefined) {
      values.failureReason = patch.failureReason;
    }
    if (patch.returnCode !== undefined) {
      values.returnCode = patch.returnCode;
    }
    await this.db.update(transfers).set(values).where(eq(transfers.id, id));
    const updated = await this.getById(id);
    if (!updated) {
      throw new Error(`transfer ${id} was not found after update`);
    }
    return updated;
  }

  async getById(id: string): Promise<TransferRecord | null> {
    const rows = await this.db.select().from(transfers).where(eq(transfers.id, id)).limit(1);
    const row = rows[0];
    return row ? toTransfer(row) : null;
  }

  async count(): Promise<number> {
    const rows = await this.db.select({ count: sql<number>`count(*)::int` }).from(transfers);
    return rows[0]?.count ?? 0;
  }
}

export class DrizzleTransferPostingRepository implements TransferPostingRepository {
  constructor(private readonly db: Database) {}

  async postLockedTransfer(input: LockedTransferPost): Promise<void> {
    const validated = buildLedgerTransaction(input.ledgerDraft);
    const lockIds = [...new Set(input.lockAccountIds)].sort();
    const transactionId = newId("ltx");
    const createdAt = new Date();

    await this.db.transaction(async (tx) => {
      for (const accountId of lockIds) {
        const locked = await tx.execute(sql`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`);
        if (locked.rows.length === 0) {
          throw new AccountNotFoundError(accountId);
        }
      }

      const existingTransfer = await tx
        .select({ id: transfers.id })
        .from(transfers)
        .where(eq(transfers.id, input.transfer.id))
        .limit(1);
      if (existingTransfer[0]) {
        await tx
          .update(idempotencyKeys)
          .set({ transferId: input.transfer.id })
          .where(and(eq(idempotencyKeys.key, input.idempotencyKey), eq(idempotencyKeys.state, "in_progress")));
        return;
      }

      if (input.fundsCheck) {
        const entryRows = await tx
          .select()
          .from(ledgerEntries)
          .where(eq(ledgerEntries.accountId, input.fundsCheck.accountId));
        const balances = deriveAccountBalances(entryRows.map(toEntry));
        if (balances.availableCents < input.fundsCheck.amountCents) {
          throw new InsufficientFundsError();
        }
      }

      await tx.insert(transfers).values({
        id: input.transfer.id,
        rail: input.transfer.rail,
        direction: input.transfer.direction,
        amountCents: input.transfer.amountCents,
        currency: input.transfer.currency,
        sourceAccountId: input.transfer.sourceAccountId,
        destinationAccountId: input.transfer.destinationAccountId,
        counterpartyName: input.transfer.counterpartyName,
        counterpartyRouting: input.transfer.counterpartyRouting,
        counterpartyAccount: input.transfer.counterpartyAccount,
        counterpartyEmail: input.transfer.counterpartyEmail,
        counterpartyPhone: input.transfer.counterpartyPhone,
        cpaTransactionCode: input.transfer.cpaTransactionCode,
        interacDeliveryMode: input.transfer.interacDeliveryMode,
        status: input.transfer.status,
        returnCode: input.transfer.returnCode,
        railReference: input.transfer.railReference,
        failureReason: input.transfer.failureReason,
        createdAt: input.transfer.createdAt,
        updatedAt: input.transfer.updatedAt,
      });

      await tx.insert(ledgerTransactions).values({
        id: transactionId,
        transferId: validated.transferId,
        kind: validated.kind,
        description: validated.description,
        createdAt,
      });
      await tx.insert(ledgerEntries).values(
        validated.entries.map((entry) => ({
          id: newId("le"),
          ledgerTransactionId: transactionId,
          accountId: entry.accountId,
          direction: entry.direction,
          layer: entry.layer,
          amountCents: entry.amountCents,
          currency: entry.currency,
          createdAt,
        })),
      );

      await tx
        .update(idempotencyKeys)
        .set({ transferId: input.transfer.id })
        .where(and(eq(idempotencyKeys.key, input.idempotencyKey), eq(idempotencyKeys.state, "in_progress")));
    });
  }

  async cancelLockedTransfer(input: LockedTransferCancel): Promise<TransferRecord> {
    const validated = buildLedgerTransaction(input.ledgerDraft);
    const lockIds = [...new Set(input.lockAccountIds)].sort();
    const transactionId = newId("ltx");
    const createdAt = input.cancelledAt;

    return this.db.transaction(async (tx) => {
      for (const accountId of lockIds) {
        const locked = await tx.execute(sql`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`);
        if (locked.rows.length === 0) {
          throw new AccountNotFoundError(accountId);
        }
      }

      const lockedTransfer = await tx.execute(
        sql`SELECT id, rail, status, source_account_id FROM transfers WHERE id = ${input.transferId} FOR UPDATE`,
      );
      const row = lockedTransfer.rows[0] as
        | { id: string; rail: string; status: string; source_account_id: string }
        | undefined;
      if (!row) {
        throw new TransferNotFoundError(input.transferId);
      }
      if (row.rail !== "interac") {
        throw new ValidationFailedError("only pending Interac transfers can be cancelled");
      }
      if (row.status !== "pending") {
        throw new TransferNotPendingError();
      }

      const existingRelease = await tx
        .select({ id: ledgerTransactions.id })
        .from(ledgerTransactions)
        .where(
          and(eq(ledgerTransactions.transferId, input.transferId), eq(ledgerTransactions.kind, "hold_release")),
        )
        .limit(1);

      if (!existingRelease[0]) {
        await tx.insert(ledgerTransactions).values({
          id: transactionId,
          transferId: validated.transferId,
          kind: validated.kind,
          description: validated.description,
          createdAt,
        });
        await tx.insert(ledgerEntries).values(
          validated.entries.map((entry) => ({
            id: newId("le"),
            ledgerTransactionId: transactionId,
            accountId: entry.accountId,
            direction: entry.direction,
            layer: entry.layer,
            amountCents: entry.amountCents,
            currency: entry.currency,
            createdAt,
          })),
        );
      }

      const cancelledRows = await tx
        .update(transfers)
        .set({ status: "cancelled", updatedAt: createdAt })
        .where(and(eq(transfers.id, input.transferId), eq(transfers.status, "pending")))
        .returning({ id: transfers.id });
      if (cancelledRows.length === 0) {
        throw new TransferNotPendingError();
      }

      const updated = await tx.select().from(transfers).where(eq(transfers.id, input.transferId)).limit(1);
      const cancelled = updated[0];
      if (!cancelled) {
        throw new TransferNotFoundError(input.transferId);
      }
      return toTransfer(cancelled);
    });
  }

  async failLockedTransfer(input: LockedTransferFail): Promise<TransferRecord> {
    const validated = buildLedgerTransaction(input.ledgerDraft);
    const lockIds = [...new Set(input.lockAccountIds)].sort();
    const transactionId = newId("ltx");
    const createdAt = input.failedAt;

    return this.db.transaction(async (tx) => {
      for (const accountId of lockIds) {
        const locked = await tx.execute(sql`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`);
        if (locked.rows.length === 0) {
          throw new AccountNotFoundError(accountId);
        }
      }

      const lockedTransfer = await tx.execute(
        sql`SELECT id, status, rail_reference FROM transfers WHERE id = ${input.transferId} FOR UPDATE`,
      );
      const row = lockedTransfer.rows[0] as
        | { id: string; status: string; rail_reference: string | null }
        | undefined;
      if (!row) {
        throw new TransferNotFoundError(input.transferId);
      }
      if (row.status !== "pending" || row.rail_reference) {
        const current = await tx.select().from(transfers).where(eq(transfers.id, input.transferId)).limit(1);
        if (!current[0]) {
          throw new TransferNotFoundError(input.transferId);
        }
        return toTransfer(current[0]);
      }

      const existingRelease = await tx
        .select({ id: ledgerTransactions.id })
        .from(ledgerTransactions)
        .where(
          and(eq(ledgerTransactions.transferId, input.transferId), eq(ledgerTransactions.kind, "hold_release")),
        )
        .limit(1);

      if (!existingRelease[0]) {
        await tx.insert(ledgerTransactions).values({
          id: transactionId,
          transferId: validated.transferId,
          kind: validated.kind,
          description: validated.description,
          createdAt,
        });
        await tx.insert(ledgerEntries).values(
          validated.entries.map((entry) => ({
            id: newId("le"),
            ledgerTransactionId: transactionId,
            accountId: entry.accountId,
            direction: entry.direction,
            layer: entry.layer,
            amountCents: entry.amountCents,
            currency: entry.currency,
            createdAt,
          })),
        );
      }

      await tx
        .update(transfers)
        .set({
          status: "failed",
          failureReason: input.failureReason,
          updatedAt: createdAt,
        })
        .where(and(eq(transfers.id, input.transferId), eq(transfers.status, "pending")));

      const updated = await tx.select().from(transfers).where(eq(transfers.id, input.transferId)).limit(1);
      if (!updated[0]) {
        throw new TransferNotFoundError(input.transferId);
      }
      return toTransfer(updated[0]);
    });
  }

  async lockTransferForOutcome(input: LockedOutcomeApply): Promise<TransferRecord> {
    const lockIds = [...new Set(input.lockAccountIds)].sort();
    return this.db.transaction(async (tx) => {
      for (const accountId of lockIds) {
        const locked = await tx.execute(sql`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`);
        if (locked.rows.length === 0) {
          throw new AccountNotFoundError(accountId);
        }
      }

      const lockedTransfer = await tx.execute(
        sql`SELECT id FROM transfers WHERE id = ${input.transferId} FOR UPDATE`,
      );
      if (lockedTransfer.rows.length === 0) {
        throw new TransferNotFoundError(input.transferId);
      }

      const current = await tx.select().from(transfers).where(eq(transfers.id, input.transferId)).limit(1);
      if (!current[0]) {
        throw new TransferNotFoundError(input.transferId);
      }
      return toTransfer(current[0]);
    });
  }
}

function toIdempotency(row: typeof idempotencyKeys.$inferSelect): IdempotencyRecord {
  return {
    key: row.key,
    requestHash: row.requestHash,
    state: row.state as IdempotencyRecord["state"],
    transferId: row.transferId,
    responseStatus: row.responseStatus,
    responseBody: row.responseBody,
    createdAt: row.createdAt,
  };
}

const IDEMPOTENCY_LEASE_MS = 30_000;

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    if ("code" in current && (current as { code?: string }).code === "23505") {
      return true;
    }
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

export class DrizzleIdempotencyRepository implements IdempotencyRepository {
  private leaseToken: string | null = null;

  constructor(private readonly db: Database) {}

  async tryReserve(key: string, requestHash: string, createdAt: Date): Promise<IdempotencyRecord | null> {
    try {
      await this.db.insert(idempotencyKeys).values({
        key,
        requestHash,
        state: "in_progress",
        transferId: null,
        responseStatus: null,
        responseBody: null,
        createdAt,
      });
      return null;
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      const existing = await this.get(key);
      if (!existing) {
        throw error;
      }
      return existing;
    }
  }

  async get(key: string): Promise<IdempotencyRecord | null> {
    const rows = await this.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key)).limit(1);
    const row = rows[0];
    return row ? toIdempotency(row) : null;
  }

  async complete(
    key: string,
    input: {
      transferId: string | null;
      responseStatus: number;
      responseBody: string;
    },
  ): Promise<void> {
    await this.db
      .update(idempotencyKeys)
      .set({
        state: "completed",
        transferId: input.transferId,
        responseStatus: input.responseStatus,
        responseBody: input.responseBody,
      })
      .where(and(eq(idempotencyKeys.key, key), eq(idempotencyKeys.state, "in_progress")));
  }

  async tryAcquire(key: string): Promise<boolean> {
    const token = this.leaseToken ?? crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + IDEMPOTENCY_LEASE_MS);
    const updated = await this.db
      .update(idempotencyKeys)
      .set({ leaseToken: token, leaseExpiresAt: expiresAt })
      .where(
        and(
          eq(idempotencyKeys.key, key),
          or(
            isNull(idempotencyKeys.leaseToken),
            lt(idempotencyKeys.leaseExpiresAt, now),
            eq(idempotencyKeys.leaseToken, token),
          ),
        ),
      )
      .returning({ key: idempotencyKeys.key });
    if (!updated[0]) {
      return false;
    }
    this.leaseToken = token;
    return true;
  }

  async renew(key: string): Promise<boolean> {
    const token = this.leaseToken;
    if (!token) {
      return false;
    }
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_LEASE_MS);
    const updated = await this.db
      .update(idempotencyKeys)
      .set({ leaseExpiresAt: expiresAt })
      .where(and(eq(idempotencyKeys.key, key), eq(idempotencyKeys.leaseToken, token)))
      .returning({ key: idempotencyKeys.key });
    return Boolean(updated[0]) && this.leaseToken === token;
  }

  async release(key: string): Promise<void> {
    if (!this.leaseToken) {
      return;
    }
    const token = this.leaseToken;
    this.leaseToken = null;
    await this.db
      .update(idempotencyKeys)
      .set({ leaseToken: null, leaseExpiresAt: null })
      .where(and(eq(idempotencyKeys.key, key), eq(idempotencyKeys.leaseToken, token)));
  }
}
