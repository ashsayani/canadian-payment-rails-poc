ALTER TABLE "simulator_transfers" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
UPDATE "simulator_transfers" SET "idempotency_key" = "transfer_id" WHERE "idempotency_key" IS NULL;--> statement-breakpoint
ALTER TABLE "simulator_transfers" ALTER COLUMN "idempotency_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "simulator_transfers" ADD CONSTRAINT "simulator_transfers_idempotency_key_unique" UNIQUE("idempotency_key");
