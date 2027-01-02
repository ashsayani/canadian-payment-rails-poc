import { and, asc, eq, or, sql } from "drizzle-orm";
import { AccountNotFoundError, TransferNotFoundError } from "../../domain/errors";
import {
  SYSTEM_ACCOUNT_IDS,
  buildPendingInRelease,
  buildPendingOutHoldRelease,
  buildPostedReversal,
  buildPostedSettlement,
  type LedgerTransactionDraft,
} from "../../domain/ledger";
import {
  decideWebhookTransition,
  type TransferDirectionName,
  type TransferRailName,
  type TransferStatusName,
  type WebhookLedgerAction,
} from "../../domain/transfer-state";
import type {
  IncomingWebhookEvent,
  TransferRecord,
  WebhookEventRecord,
  WebhookProcessResult,
  WebhookProcessingRepository,
} from "../../services/ports";
import type { Database } from "./client";
import { newId } from "./ids";
import { ledgerEntries, ledgerTransactions, transfers, webhookEvents } from "./schema";

function toTransfer(row: typeof transfers.$inferSelect): TransferRecord {
  return {
    id: row.id,
    rail: row.rail as TransferRecord["rail"],
    direction: row.direction as TransferRecord["direction"],
    amountCents: row.amountCents,
    currency: "CAD",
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

function toWebhookEvent(row: typeof webhookEvents.$inferSelect): WebhookEventRecord {
  return {
    eventId: row.eventId,
    eventName: row.eventName,
    railReference: row.railReference,
    transferId: row.transferId,
    payload: row.payload,
    outcome: row.outcome as WebhookEventRecord["outcome"],
    receivedAt: row.receivedAt,
    processedAt: row.processedAt,
  };
}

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

function clearingAccountId(rail: TransferRailName): string {
  return rail === "interac" ? SYSTEM_ACCOUNT_IDS.interacClearing : SYSTEM_ACCOUNT_IDS.eftClearing;
}

function draftsForAction(transfer: TransferRecord, action: WebhookLedgerAction): LedgerTransactionDraft[] {
  const clearing = clearingAccountId(transfer.rail);
  const common = {
    customerAccountId: transfer.sourceAccountId,
    clearingAccountId: clearing,
    amountCents: transfer.amountCents,
    transferId: transfer.id,
  };

  if (action === "settle_outgoing") {
    return [
      buildPendingOutHoldRelease({
        ...common,
        description: `Release hold ${transfer.id}`,
      }),
      buildPostedSettlement({
        ...common,
        direction: "credit",
        description: `Settle outgoing transfer ${transfer.id}`,
      }),
    ];
  }
  if (action === "settle_incoming") {
    return [
      buildPendingInRelease({
        ...common,
        description: `Release pending in ${transfer.id}`,
      }),
      buildPostedSettlement({
        ...common,
        direction: "debit",
        description: `Settle incoming transfer ${transfer.id}`,
      }),
    ];
  }
  if (action === "release_outgoing") {
    return [
      buildPendingOutHoldRelease({
        ...common,
        description: `Release hold ${transfer.id}`,
      }),
    ];
  }
  if (action === "release_incoming") {
    return [
      buildPendingInRelease({
        ...common,
        description: `Release pending in ${transfer.id}`,
      }),
    ];
  }
  if (action === "reverse_outgoing") {
    return [
      buildPostedReversal({
        ...common,
        direction: "credit",
        description: `Reverse settled outgoing transfer ${transfer.id}`,
      }),
    ];
  }
  return [
    buildPostedReversal({
      ...common,
      direction: "debit",
      description: `Reverse settled incoming transfer ${transfer.id}`,
    }),
  ];
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function insertLedgerDraft(tx: Tx, draft: LedgerTransactionDraft, createdAt: Date): Promise<void> {
  const existing = await tx
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.transferId, draft.transferId ?? ""), eq(ledgerTransactions.kind, draft.kind)))
    .limit(1);
  if (existing[0]) {
    return;
  }

  const transactionId = newId("ltx");
  await tx.insert(ledgerTransactions).values({
    id: transactionId,
    transferId: draft.transferId,
    kind: draft.kind,
    description: draft.description,
    createdAt,
  });
  await tx.insert(ledgerEntries).values(
    draft.entries.map((entry) => ({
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

async function lockAccounts(tx: Tx, accountIds: string[]): Promise<void> {
  const lockIds = [...new Set(accountIds)].sort();
  for (const accountId of lockIds) {
    const locked = await tx.execute(sql`SELECT id FROM accounts WHERE id = ${accountId} FOR UPDATE`);
    if (locked.rows.length === 0) {
      throw new AccountNotFoundError(accountId);
    }
  }
}

async function findTransfer(
  tx: Tx | Database,
  railReference: string | null,
  transferId: string | null,
): Promise<TransferRecord | null> {
  if (railReference) {
    const byReference = await tx.select().from(transfers).where(eq(transfers.railReference, railReference)).limit(1);
    if (byReference[0]) {
      return toTransfer(byReference[0]);
    }
  }
  if (transferId) {
    const byId = await tx.select().from(transfers).where(eq(transfers.id, transferId)).limit(1);
    if (byId[0]) {
      return toTransfer(byId[0]);
    }
  }
  return null;
}

async function applyToLockedTransfer(
  tx: Tx,
  transfer: TransferRecord,
  event: IncomingWebhookEvent,
): Promise<WebhookProcessResult["outcome"]> {
  const decision = decideWebhookTransition({
    rail: transfer.rail as TransferRailName,
    direction: transfer.direction as TransferDirectionName,
    status: transfer.status as TransferStatusName,
    event: event.eventName,
  });

  if (decision.action === "ignore") {
    return "ignored";
  }

  const lockIds =
    transfer.destinationAccountId !== null
      ? [transfer.sourceAccountId, transfer.destinationAccountId]
      : [transfer.sourceAccountId];
  await lockAccounts(tx, lockIds);

  const locked = await tx.execute(sql`SELECT id FROM transfers WHERE id = ${transfer.id} FOR UPDATE`);
  if (locked.rows.length === 0) {
    throw new TransferNotFoundError(transfer.id);
  }

  const currentRows = await tx.select().from(transfers).where(eq(transfers.id, transfer.id)).limit(1);
  const current = currentRows[0] ? toTransfer(currentRows[0]) : null;
  if (!current) {
    throw new TransferNotFoundError(transfer.id);
  }

  const latest = decideWebhookTransition({
    rail: current.rail as TransferRailName,
    direction: current.direction as TransferDirectionName,
    status: current.status as TransferStatusName,
    event: event.eventName,
  });
  if (latest.action === "ignore") {
    return "ignored";
  }

  const createdAt = event.receivedAt;
  for (const draft of draftsForAction(current, latest.ledger)) {
    await insertLedgerDraft(tx, draft, createdAt);
  }

  await tx
    .update(transfers)
    .set({
      status: latest.nextStatus,
      returnCode: latest.storeReturnCode ? event.returnCode : current.returnCode,
      failureReason: latest.nextStatus === "failed" ? event.failureReason : current.failureReason,
      updatedAt: createdAt,
    })
    .where(eq(transfers.id, current.id));

  return "applied";
}

export class DrizzleWebhookProcessingRepository implements WebhookProcessingRepository {
  constructor(private readonly db: Database) {}

  async getByEventId(eventId: string): Promise<WebhookEventRecord | null> {
    const rows = await this.db.select().from(webhookEvents).where(eq(webhookEvents.eventId, eventId)).limit(1);
    return rows[0] ? toWebhookEvent(rows[0]) : null;
  }

  async processIncoming(event: IncomingWebhookEvent): Promise<WebhookProcessResult> {
    try {
      const result = await this.db.transaction(async (tx) => {
        await tx.insert(webhookEvents).values({
          eventId: event.eventId,
          eventName: event.eventName,
          railReference: event.railReference,
          transferId: null,
          payload: event.payload,
          outcome: "unmatched",
          receivedAt: event.receivedAt,
          processedAt: null,
        });

        return this.applyStoredEvent(tx, event);
      });
      if (result.outcome === "unmatched") {
        await this.reconcileIfReferenceSaved(event, result.transferId);
        const stored = await this.getByEventId(event.eventId);
        if (stored && stored.outcome !== "unmatched") {
          return { duplicate: false, outcome: stored.outcome, transferId: stored.transferId };
        }
      }
      return result;
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.getByEventId(event.eventId);
        if (existing?.outcome === "unmatched") {
          await this.reconcileIfReferenceSaved(event, existing.transferId);
        }
        return { duplicate: true, outcome: "duplicate", transferId: existing?.transferId ?? null };
      }
      throw error;
    }
  }

  async reconcileUnmatched(input: { transferId: string; railReference: string; processedAt: Date }): Promise<void> {
    const unmatched = await this.db
      .select()
      .from(webhookEvents)
      .where(
        and(
          eq(webhookEvents.outcome, "unmatched"),
          or(eq(webhookEvents.railReference, input.railReference), eq(webhookEvents.transferId, input.transferId)),
        ),
      )
      .orderBy(asc(webhookEvents.receivedAt), asc(webhookEvents.eventId));

    for (const row of unmatched) {
      await this.db.transaction(async (tx) => {
        const locked = await tx.execute(
          sql`SELECT event_id, outcome FROM webhook_events WHERE event_id = ${row.eventId} FOR UPDATE`,
        );
        const current = locked.rows[0] as { event_id: string; outcome: string } | undefined;
        if (!current || current.outcome !== "unmatched") {
          return;
        }
        await this.applyStoredEvent(tx, {
          eventId: row.eventId,
          eventName: row.eventName,
          railReference: row.railReference,
          transferId: row.transferId ?? input.transferId,
          payload: row.payload,
          returnCode: extractReturnCode(row.payload),
          failureReason: extractFailureReason(row.payload),
          receivedAt: input.processedAt,
        });
      });
    }
  }

  private async reconcileIfReferenceSaved(
    event: IncomingWebhookEvent,
    transferId: string | null,
  ): Promise<void> {
    const matched = await findTransfer(this.db, event.railReference, transferId ?? event.transferId);
    if (!matched?.railReference) {
      return;
    }
    await this.reconcileUnmatched({
      transferId: matched.id,
      railReference: matched.railReference,
      processedAt: event.receivedAt,
    });
  }

  private async applyStoredEvent(tx: Tx, event: IncomingWebhookEvent): Promise<WebhookProcessResult> {
    const matched = await findTransfer(tx, event.railReference, event.transferId);
    const referenceSaved = Boolean(matched?.railReference);
    if (!matched || !referenceSaved) {
      await tx
        .update(webhookEvents)
        .set({
          transferId: matched?.id ?? null,
          outcome: "unmatched",
          processedAt: event.receivedAt,
        })
        .where(eq(webhookEvents.eventId, event.eventId));
      return { duplicate: false, outcome: "unmatched", transferId: matched?.id ?? null };
    }

    const outcome = await applyToLockedTransfer(tx, matched, event);
    await tx
      .update(webhookEvents)
      .set({
        transferId: matched.id,
        outcome,
        processedAt: event.receivedAt,
      })
      .where(eq(webhookEvents.eventId, event.eventId));
    return { duplicate: false, outcome, transferId: matched.id };
  }
}

function extractReturnCode(payload: string): string | null {
  try {
    const parsed = JSON.parse(payload) as { data?: { returnCode?: string } };
    return parsed.data?.returnCode ?? null;
  } catch {
    return null;
  }
}

function extractFailureReason(payload: string): string | null {
  try {
    const parsed = JSON.parse(payload) as { data?: { failureReason?: string } };
    return parsed.data?.failureReason ?? null;
  } catch {
    return null;
  }
}
