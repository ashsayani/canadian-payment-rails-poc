import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const cadCents = (name: string) => bigint(name, { mode: "number" });

export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    normalBalance: text("normal_balance").notNull(),
    currency: text("currency").notNull().default("CAD"),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    check("accounts_kind_check", sql`${table.kind} IN ('customer', 'system')`),
    check("accounts_normal_balance_check", sql`${table.normalBalance} IN ('debit', 'credit')`),
    check("accounts_currency_cad_check", sql`${table.currency} = 'CAD'`),
  ],
);

export const transfers = pgTable(
  "transfers",
  {
    id: text("id").primaryKey(),
    rail: text("rail").notNull(),
    direction: text("direction").notNull(),
    amountCents: cadCents("amount_cents").notNull(),
    currency: text("currency").notNull().default("CAD"),
    sourceAccountId: text("source_account_id")
      .notNull()
      .references(() => accounts.id),
    destinationAccountId: text("destination_account_id").references(() => accounts.id),
    counterpartyName: text("counterparty_name"),
    counterpartyRouting: text("counterparty_routing"),
    counterpartyAccount: text("counterparty_account"),
    counterpartyEmail: text("counterparty_email"),
    counterpartyPhone: text("counterparty_phone"),
    cpaTransactionCode: text("cpa_transaction_code"),
    interacDeliveryMode: text("interac_delivery_mode"),
    status: text("status").notNull(),
    returnCode: text("return_code"),
    railReference: text("rail_reference").unique(),
    failureReason: text("failure_reason"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    check("transfers_rail_check", sql`${table.rail} IN ('eft', 'interac', 'book')`),
    check("transfers_direction_check", sql`${table.direction} IN ('credit', 'debit')`),
    check("transfers_amount_cents_positive", sql`${table.amountCents} > 0`),
    check("transfers_currency_cad_check", sql`${table.currency} = 'CAD'`),
    check(
      "transfers_cpa_code_length",
      sql`${table.cpaTransactionCode} IS NULL OR length(${table.cpaTransactionCode}) = 3`,
    ),
    check(
      "transfers_interac_delivery_mode_check",
      sql`${table.interacDeliveryMode} IS NULL OR ${table.interacDeliveryMode} IN ('autodeposit', 'security_question')`,
    ),
    check(
      "transfers_status_check",
      sql`${table.status} IN ('pending', 'completed', 'returned', 'declined', 'expired', 'cancelled', 'failed')`,
    ),
    check("transfers_interac_credit_only", sql`${table.rail} <> 'interac' OR ${table.direction} = 'credit'`),
    check(
      "transfers_eft_counterparty_required",
      sql`${table.rail} <> 'eft' OR (${table.counterpartyRouting} IS NOT NULL AND ${table.counterpartyAccount} IS NOT NULL AND ${table.cpaTransactionCode} IS NOT NULL)`,
    ),
    check(
      "transfers_interac_contact_required",
      sql`${table.rail} <> 'interac' OR ${table.counterpartyEmail} IS NOT NULL OR ${table.counterpartyPhone} IS NOT NULL`,
    ),
    check(
      "transfers_book_destination_required",
      sql`${table.rail} <> 'book' OR (${table.destinationAccountId} IS NOT NULL AND ${table.destinationAccountId} <> ${table.sourceAccountId})`,
    ),
    index("transfers_source_idx").on(table.sourceAccountId, table.createdAt),
    index("transfers_status_idx").on(table.status),
  ],
);

export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: text("id").primaryKey(),
    transferId: text("transfer_id").references(() => transfers.id),
    kind: text("kind").notNull(),
    description: text("description").notNull(),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    check(
      "ledger_transactions_kind_check",
      sql`${table.kind} IN ('opening', 'hold', 'hold_release', 'settlement', 'reversal', 'book')`,
    ),
    unique("ledger_transactions_transfer_kind_uidx").on(table.transferId, table.kind),
    index("ledger_transactions_transfer_idx").on(table.transferId),
  ],
);

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: text("id").primaryKey(),
    ledgerTransactionId: text("ledger_transaction_id")
      .notNull()
      .references(() => ledgerTransactions.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    direction: text("direction").notNull(),
    layer: text("layer").notNull(),
    amountCents: cadCents("amount_cents").notNull(),
    currency: text("currency").notNull().default("CAD"),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    check("ledger_entries_direction_check", sql`${table.direction} IN ('debit', 'credit')`),
    check("ledger_entries_layer_check", sql`${table.layer} IN ('posted', 'pending_out', 'pending_in')`),
    check("ledger_entries_amount_cents_positive", sql`${table.amountCents} > 0`),
    check("ledger_entries_currency_cad_check", sql`${table.currency} = 'CAD'`),
    index("ledger_entries_account_idx").on(table.accountId, table.layer, table.direction),
    index("ledger_entries_txn_idx").on(table.ledgerTransactionId),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    key: text("key").primaryKey(),
    requestHash: text("request_hash").notNull(),
    state: text("state").notNull(),
    transferId: text("transfer_id").references(() => transfers.id),
    responseStatus: integer("response_status"),
    responseBody: text("response_body"),
    leaseToken: text("lease_token"),
    leaseExpiresAt: timestamptz("lease_expires_at"),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    check("idempotency_keys_length_check", sql`length(${table.key}) BETWEEN 1 AND 180`),
    check("idempotency_keys_state_check", sql`${table.state} IN ('in_progress', 'completed')`),
  ],
);

export const webhookEvents = pgTable(
  "webhook_events",
  {
    eventId: text("event_id").primaryKey(),
    eventName: text("event_name").notNull(),
    railReference: text("rail_reference"),
    transferId: text("transfer_id").references(() => transfers.id),
    payload: text("payload").notNull(),
    outcome: text("outcome").notNull(),
    receivedAt: timestamptz("received_at").notNull(),
    processedAt: timestamptz("processed_at"),
  },
  (table) => [
    check("webhook_events_outcome_check", sql`${table.outcome} IN ('applied', 'ignored', 'unmatched')`),
    index("webhook_events_ref_idx").on(table.railReference),
  ],
);

export const simulatorTransfers = pgTable(
  "simulator_transfers",
  {
    railReference: text("rail_reference").primaryKey(),
    transferId: text("transfer_id").notNull().unique(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    rail: text("rail").notNull(),
    direction: text("direction").notNull(),
    state: text("state").notNull(),
    autoOutcome: text("auto_outcome"),
    deliverAt: timestamptz("deliver_at"),
    amountCents: cadCents("amount_cents").notNull().default(1),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    check("simulator_transfers_rail_check", sql`${table.rail} IN ('eft', 'interac')`),
    check("simulator_transfers_amount_cents_positive", sql`${table.amountCents} > 0`),
  ],
);

export const simulatorEvents = pgTable(
  "simulator_events",
  {
    eventId: text("event_id").primaryKey(),
    railReference: text("rail_reference")
      .notNull()
      .references(() => simulatorTransfers.railReference),
    eventName: text("event_name").notNull(),
    payload: text("payload").notNull(),
    createdAt: timestamptz("created_at").notNull(),
    deliverAt: timestamptz("deliver_at").notNull(),
    nextAttemptAt: timestamptz("next_attempt_at").notNull(),
    status: text("status").notNull().default("pending"),
    signatureMode: text("signature_mode").notNull().default("valid"),
    attemptCount: integer("attempt_count").notNull().default(0),
    claimedAt: timestamptz("claimed_at"),
  },
  (table) => [
    check("simulator_events_status_check", sql`${table.status} IN ('pending', 'delivering', 'delivered')`),
    check("simulator_events_signature_mode_check", sql`${table.signatureMode} IN ('valid', 'invalid')`),
    index("simulator_events_due_idx").on(table.status, table.nextAttemptAt),
  ],
);

export const simulatorDeliveries = pgTable(
  "simulator_deliveries",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id")
      .notNull()
      .references(() => simulatorEvents.eventId),
    attempt: integer("attempt").notNull(),
    signatureMode: text("signature_mode").notNull(),
    responseStatus: integer("response_status"),
    deliveredAt: timestamptz("delivered_at").notNull(),
  },
  (table) => [
    check("simulator_deliveries_signature_mode_check", sql`${table.signatureMode} IN ('valid', 'invalid')`),
  ],
);
