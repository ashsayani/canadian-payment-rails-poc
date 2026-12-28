CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"normal_balance" text NOT NULL,
	"currency" text DEFAULT 'CAD' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "accounts_kind_check" CHECK ("accounts"."kind" IN ('customer', 'system')),
	CONSTRAINT "accounts_normal_balance_check" CHECK ("accounts"."normal_balance" IN ('debit', 'credit')),
	CONSTRAINT "accounts_currency_cad_check" CHECK ("accounts"."currency" = 'CAD')
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"request_hash" text NOT NULL,
	"state" text NOT NULL,
	"transfer_id" text,
	"response_status" integer,
	"response_body" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_keys_length_check" CHECK (length("idempotency_keys"."key") BETWEEN 1 AND 180),
	CONSTRAINT "idempotency_keys_state_check" CHECK ("idempotency_keys"."state" IN ('in_progress', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"ledger_transaction_id" text NOT NULL,
	"account_id" text NOT NULL,
	"direction" text NOT NULL,
	"layer" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"currency" text DEFAULT 'CAD' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ledger_entries_direction_check" CHECK ("ledger_entries"."direction" IN ('debit', 'credit')),
	CONSTRAINT "ledger_entries_layer_check" CHECK ("ledger_entries"."layer" IN ('posted', 'pending_out', 'pending_in')),
	CONSTRAINT "ledger_entries_amount_cents_positive" CHECK ("ledger_entries"."amount_cents" > 0),
	CONSTRAINT "ledger_entries_currency_cad_check" CHECK ("ledger_entries"."currency" = 'CAD')
);
--> statement-breakpoint
CREATE TABLE "ledger_transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"transfer_id" text,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ledger_transactions_transfer_kind_uidx" UNIQUE("transfer_id","kind"),
	CONSTRAINT "ledger_transactions_kind_check" CHECK ("ledger_transactions"."kind" IN ('opening', 'hold', 'hold_release', 'settlement', 'reversal', 'book'))
);
--> statement-breakpoint
CREATE TABLE "simulator_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"signature_mode" text NOT NULL,
	"response_status" integer,
	"delivered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "simulator_deliveries_signature_mode_check" CHECK ("simulator_deliveries"."signature_mode" IN ('valid', 'invalid'))
);
--> statement-breakpoint
CREATE TABLE "simulator_events" (
	"event_id" text PRIMARY KEY NOT NULL,
	"rail_reference" text NOT NULL,
	"event_name" text NOT NULL,
	"payload" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "simulator_transfers" (
	"rail_reference" text PRIMARY KEY NOT NULL,
	"transfer_id" text NOT NULL,
	"rail" text NOT NULL,
	"direction" text NOT NULL,
	"state" text NOT NULL,
	"auto_outcome" text,
	"deliver_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "simulator_transfers_transfer_id_unique" UNIQUE("transfer_id"),
	CONSTRAINT "simulator_transfers_rail_check" CHECK ("simulator_transfers"."rail" IN ('eft', 'interac'))
);
--> statement-breakpoint
CREATE TABLE "transfers" (
	"id" text PRIMARY KEY NOT NULL,
	"rail" text NOT NULL,
	"direction" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"currency" text DEFAULT 'CAD' NOT NULL,
	"source_account_id" text NOT NULL,
	"destination_account_id" text,
	"counterparty_name" text,
	"counterparty_routing" text,
	"counterparty_account" text,
	"counterparty_email" text,
	"counterparty_phone" text,
	"cpa_transaction_code" text,
	"interac_delivery_mode" text,
	"status" text NOT NULL,
	"return_code" text,
	"rail_reference" text,
	"failure_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "transfers_rail_reference_unique" UNIQUE("rail_reference"),
	CONSTRAINT "transfers_rail_check" CHECK ("transfers"."rail" IN ('eft', 'interac', 'book')),
	CONSTRAINT "transfers_direction_check" CHECK ("transfers"."direction" IN ('credit', 'debit')),
	CONSTRAINT "transfers_amount_cents_positive" CHECK ("transfers"."amount_cents" > 0),
	CONSTRAINT "transfers_currency_cad_check" CHECK ("transfers"."currency" = 'CAD'),
	CONSTRAINT "transfers_cpa_code_length" CHECK ("transfers"."cpa_transaction_code" IS NULL OR length("transfers"."cpa_transaction_code") = 3),
	CONSTRAINT "transfers_interac_delivery_mode_check" CHECK ("transfers"."interac_delivery_mode" IS NULL OR "transfers"."interac_delivery_mode" IN ('autodeposit', 'security_question')),
	CONSTRAINT "transfers_status_check" CHECK ("transfers"."status" IN ('pending', 'completed', 'returned', 'declined', 'expired', 'cancelled', 'failed')),
	CONSTRAINT "transfers_interac_credit_only" CHECK ("transfers"."rail" <> 'interac' OR "transfers"."direction" = 'credit'),
	CONSTRAINT "transfers_eft_counterparty_required" CHECK ("transfers"."rail" <> 'eft' OR ("transfers"."counterparty_routing" IS NOT NULL AND "transfers"."counterparty_account" IS NOT NULL AND "transfers"."cpa_transaction_code" IS NOT NULL)),
	CONSTRAINT "transfers_interac_contact_required" CHECK ("transfers"."rail" <> 'interac' OR "transfers"."counterparty_email" IS NOT NULL OR "transfers"."counterparty_phone" IS NOT NULL),
	CONSTRAINT "transfers_book_destination_required" CHECK ("transfers"."rail" <> 'book' OR ("transfers"."destination_account_id" IS NOT NULL AND "transfers"."destination_account_id" <> "transfers"."source_account_id"))
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"event_id" text PRIMARY KEY NOT NULL,
	"event_name" text NOT NULL,
	"rail_reference" text,
	"transfer_id" text,
	"payload" text NOT NULL,
	"outcome" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_events_outcome_check" CHECK ("webhook_events"."outcome" IN ('applied', 'ignored', 'unmatched'))
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_deliveries" ADD CONSTRAINT "simulator_deliveries_event_id_simulator_events_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."simulator_events"("event_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulator_events" ADD CONSTRAINT "simulator_events_rail_reference_simulator_transfers_rail_reference_fk" FOREIGN KEY ("rail_reference") REFERENCES "public"."simulator_transfers"("rail_reference") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_source_account_id_accounts_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_destination_account_id_accounts_id_fk" FOREIGN KEY ("destination_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entries_account_idx" ON "ledger_entries" USING btree ("account_id","layer","direction");--> statement-breakpoint
CREATE INDEX "ledger_entries_txn_idx" ON "ledger_entries" USING btree ("ledger_transaction_id");--> statement-breakpoint
CREATE INDEX "ledger_transactions_transfer_idx" ON "ledger_transactions" USING btree ("transfer_id");--> statement-breakpoint
CREATE INDEX "transfers_source_idx" ON "transfers" USING btree ("source_account_id","created_at");--> statement-breakpoint
CREATE INDEX "transfers_status_idx" ON "transfers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "webhook_events_ref_idx" ON "webhook_events" USING btree ("rail_reference");