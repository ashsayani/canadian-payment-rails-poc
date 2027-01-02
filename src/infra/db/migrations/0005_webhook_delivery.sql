ALTER TABLE "simulator_transfers" ADD COLUMN "amount_cents" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "simulator_transfers" ADD CONSTRAINT "simulator_transfers_amount_cents_positive" CHECK ("simulator_transfers"."amount_cents" > 0);--> statement-breakpoint
ALTER TABLE "simulator_events" ADD COLUMN "deliver_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "simulator_events" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "simulator_events" ADD COLUMN "status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "simulator_events" ADD COLUMN "signature_mode" text DEFAULT 'valid' NOT NULL;--> statement-breakpoint
ALTER TABLE "simulator_events" ADD COLUMN "attempt_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "simulator_events" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
UPDATE "simulator_events" SET "deliver_at" = "created_at" WHERE "deliver_at" IS NULL;--> statement-breakpoint
UPDATE "simulator_events" SET "next_attempt_at" = "created_at" WHERE "next_attempt_at" IS NULL;--> statement-breakpoint
ALTER TABLE "simulator_events" ALTER COLUMN "deliver_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "simulator_events" ALTER COLUMN "next_attempt_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "simulator_events" ADD CONSTRAINT "simulator_events_status_check" CHECK ("simulator_events"."status" IN ('pending', 'delivering', 'delivered'));--> statement-breakpoint
ALTER TABLE "simulator_events" ADD CONSTRAINT "simulator_events_signature_mode_check" CHECK ("simulator_events"."signature_mode" IN ('valid', 'invalid'));--> statement-breakpoint
CREATE INDEX "simulator_events_due_idx" ON "simulator_events" USING btree ("status","next_attempt_at");
