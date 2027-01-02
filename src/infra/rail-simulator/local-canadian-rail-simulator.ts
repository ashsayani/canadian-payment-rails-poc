import { createHash } from "node:crypto";
import { desc, eq, or, sql } from "drizzle-orm";
import { TransferNotFoundError, ValidationFailedError } from "../../domain/errors";
import type {
  InteracDeliveryMode,
  RailCancelTransfer,
  RailGateway,
  RailSubmitResult,
  RailSubmitTransfer,
  SimulatorControl,
  SimulatorEventView,
  SimulatorTriggerInput,
} from "../../services/ports";
import type { Database } from "../db/client";
import { simulatorDeliveries, simulatorEvents, simulatorTransfers } from "../db/schema";
import { deliverDueEvents, materializeDueSimulatorEvents } from "./delivery";
import { buildWebhookPayload, deterministicEventId } from "./payload";

export interface LocalCanadianRailSimulatorOptions {
  rejectSubmissions?: boolean;
  eftSettleDelayMs?: number;
  interacAutodepositDelayMs?: number;
  interacExpiryMs?: number;
  now?: () => Date;
}

export function deterministicRailReference(transferId: string, idempotencyKey: string): string {
  const digest = createHash("sha256")
    .update(`${transferId}:${idempotencyKey}`, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `sim_${digest}`;
}

export function readDelayMs(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function scheduleForSubmit(
  transfer: RailSubmitTransfer,
  now: Date,
  options: LocalCanadianRailSimulatorOptions,
): { autoOutcome: string | null; deliverAt: Date | null; state: string } {
  if (transfer.rail === "eft") {
    const delayMs = options.eftSettleDelayMs ?? 0;
    return {
      autoOutcome: "completed",
      deliverAt: new Date(now.getTime() + delayMs),
      state: "scheduled",
    };
  }

  const deliveryMode: InteracDeliveryMode = transfer.deliveryMode ?? "security_question";
  if (deliveryMode === "autodeposit") {
    const delayMs = options.interacAutodepositDelayMs ?? 0;
    return {
      autoOutcome: "deposited",
      deliverAt: new Date(now.getTime() + delayMs),
      state: "scheduled",
    };
  }

  const expiryMs = options.interacExpiryMs ?? 0;
  return {
    autoOutcome: "expired",
    deliverAt: new Date(now.getTime() + expiryMs),
    state: "awaiting_recipient",
  };
}

export class LocalCanadianRailSimulator implements RailGateway, SimulatorControl {
  constructor(
    private readonly db: Database,
    private readonly options: LocalCanadianRailSimulatorOptions = {},
  ) {}

  async submit(transfer: RailSubmitTransfer, idempotencyKey: string): Promise<RailSubmitResult> {
    if (this.options.rejectSubmissions) {
      throw new Error("simulator rejected the submission");
    }
    if (transfer.rail !== "eft" && transfer.rail !== "interac") {
      throw new Error("simulator accepts eft and interac transfers only");
    }

    const existing = await this.findExisting(transfer.id, idempotencyKey);
    if (existing) {
      return { railReference: existing.railReference, status: "pending" };
    }

    const now = this.options.now?.() ?? new Date();
    const schedule = scheduleForSubmit(transfer, now, this.options);
    const railReference = deterministicRailReference(transfer.id, idempotencyKey);
    try {
      await this.db.insert(simulatorTransfers).values({
        railReference,
        transferId: transfer.id,
        idempotencyKey,
        rail: transfer.rail,
        direction: transfer.direction,
        state: schedule.state,
        autoOutcome: schedule.autoOutcome,
        deliverAt: schedule.deliverAt,
        amountCents: transfer.amountCents,
        createdAt: now,
      });
    } catch (error) {
      const raced = await this.findExisting(transfer.id, idempotencyKey);
      if (raced) {
        return { railReference: raced.railReference, status: "pending" };
      }
      throw error;
    }

    const stored = await this.findByTransfer(transfer.id, railReference);
    if (stored?.state === "cancelled") {
      return { railReference: stored.railReference, status: "pending" };
    }

    return { railReference, status: "pending" };
  }

  async dropScheduledEvents(transferId: string): Promise<void> {
    const existing = await this.findByTransfer(transferId, null);
    if (!existing) {
      return;
    }
    await this.db
      .update(simulatorTransfers)
      .set({
        autoOutcome: null,
        deliverAt: null,
      })
      .where(eq(simulatorTransfers.railReference, existing.railReference));
  }

  async cancel(transfer: RailCancelTransfer): Promise<void> {
    const existing = await this.findByTransfer(transfer.transferId, transfer.railReference);
    if (existing) {
      if (existing.state === "cancelled") {
        await this.dropScheduledEvents(transfer.transferId);
        return;
      }
      await this.db
        .update(simulatorTransfers)
        .set({
          state: "cancelled",
          autoOutcome: null,
          deliverAt: null,
        })
        .where(eq(simulatorTransfers.railReference, existing.railReference));
      return;
    }

    const now = this.options.now?.() ?? new Date();
    try {
      await this.db.insert(simulatorTransfers).values({
        railReference: `sim_cancel_${transfer.transferId}`,
        transferId: transfer.transferId,
        idempotencyKey: `cancel:${transfer.transferId}`,
        rail: "interac",
        direction: "credit",
        state: "cancelled",
        autoOutcome: null,
        deliverAt: null,
        amountCents: 1,
        createdAt: now,
      });
    } catch (error) {
      const raced = await this.findByTransfer(transfer.transferId, transfer.railReference);
      if (raced) {
        if (raced.state !== "cancelled") {
          await this.db
            .update(simulatorTransfers)
            .set({
              state: "cancelled",
              autoOutcome: null,
              deliverAt: null,
            })
            .where(eq(simulatorTransfers.railReference, raced.railReference));
        }
        return;
      }
      throw error;
    }
  }

  async trigger(input: SimulatorTriggerInput): Promise<{ eventId: string }> {
    const existing = await this.findByTransfer(input.transferId, null);
    if (!existing) {
      throw new TransferNotFoundError(input.transferId);
    }
    if (existing.state === "cancelled") {
      throw new ValidationFailedError("cancelled transfers cannot emit rail webhooks");
    }

    const now = this.options.now?.() ?? new Date();
    const eventId = deterministicEventId(existing.railReference, input.outcome, input.returnCode);
    const payload = buildWebhookPayload({
      event: input.outcome,
      railReference: existing.railReference,
      transferId: existing.transferId,
      rail: existing.rail,
      direction: existing.direction,
      amountCents: existing.amountCents,
      returnCode: input.returnCode,
    });
    const deliverAt = new Date(now.getTime() + input.delayMs);
    const signatureMode = input.invalidSignature ? "invalid" : "valid";

    const storedEventId = await this.db.transaction(async (tx) => {
      const locked = await tx.execute(
        sql`SELECT rail_reference, state FROM simulator_transfers WHERE rail_reference = ${existing.railReference} FOR UPDATE`,
      );
      const lockedRow = locked.rows[0] as { rail_reference: string; state: string } | undefined;
      if (!lockedRow) {
        throw new TransferNotFoundError(input.transferId);
      }
      if (lockedRow.state === "cancelled") {
        throw new ValidationFailedError("cancelled transfers cannot emit rail webhooks");
      }

      const storedEvent = await tx
        .select()
        .from(simulatorEvents)
        .where(eq(simulatorEvents.eventId, eventId))
        .limit(1);

      if (input.duplicate) {
        const last =
          storedEvent[0] ??
          (
            await tx
              .select()
              .from(simulatorEvents)
              .where(eq(simulatorEvents.railReference, existing.railReference))
              .orderBy(desc(simulatorEvents.createdAt))
              .limit(1)
          )[0];
        if (!last) {
          throw new ValidationFailedError("duplicate delivery requires an existing simulator event");
        }
        await tx
          .update(simulatorEvents)
          .set({
            status: "pending",
            nextAttemptAt: deliverAt,
            deliverAt,
            signatureMode,
            claimedAt: null,
          })
          .where(eq(simulatorEvents.eventId, last.eventId));
        await tx
          .update(simulatorTransfers)
          .set({ autoOutcome: null, deliverAt: null })
          .where(eq(simulatorTransfers.railReference, existing.railReference));
        return last.eventId;
      }

      if (!storedEvent[0]) {
        await tx.insert(simulatorEvents).values({
          eventId,
          railReference: existing.railReference,
          eventName: input.outcome,
          payload,
          createdAt: now,
          deliverAt,
          nextAttemptAt: deliverAt,
          status: "pending",
          signatureMode,
          attemptCount: 0,
        });
      } else {
        await tx
          .update(simulatorEvents)
          .set({
            status: "pending",
            nextAttemptAt: deliverAt,
            deliverAt,
            signatureMode,
            claimedAt: null,
          })
          .where(eq(simulatorEvents.eventId, eventId));
      }

      await tx
        .update(simulatorTransfers)
        .set({ autoOutcome: null, deliverAt: null })
        .where(eq(simulatorTransfers.railReference, existing.railReference));
      return eventId;
    });

    if (input.delayMs === 0) {
      await this.deliverDue(now);
    }
    return { eventId: storedEventId };
  }

  async listEvents(): Promise<SimulatorEventView[]> {
    const events = await this.db
      .select({
        eventId: simulatorEvents.eventId,
        railReference: simulatorEvents.railReference,
        eventName: simulatorEvents.eventName,
        payload: simulatorEvents.payload,
        status: simulatorEvents.status,
        signatureMode: simulatorEvents.signatureMode,
        deliverAt: simulatorEvents.deliverAt,
        createdAt: simulatorEvents.createdAt,
        transferId: simulatorTransfers.transferId,
      })
      .from(simulatorEvents)
      .innerJoin(simulatorTransfers, eq(simulatorEvents.railReference, simulatorTransfers.railReference))
      .orderBy(desc(simulatorEvents.createdAt), desc(simulatorEvents.eventId));

    const deliveries = await this.db.select().from(simulatorDeliveries);
    return events.map((event) => ({
      eventId: event.eventId,
      railReference: event.railReference,
      transferId: event.transferId,
      eventName: event.eventName,
      payload: event.payload,
      status: event.status,
      signatureMode: event.signatureMode,
      deliverAt: event.deliverAt,
      createdAt: event.createdAt,
      deliveries: deliveries
        .filter((delivery) => delivery.eventId === event.eventId)
        .map((delivery) => ({
          id: delivery.id,
          attempt: delivery.attempt,
          signatureMode: delivery.signatureMode,
          responseStatus: delivery.responseStatus,
          deliveredAt: delivery.deliveredAt,
        })),
    }));
  }

  async deliverDue(now?: Date): Promise<{ delivered: number }> {
    return deliverDueEvents({
      db: this.db,
      now: () => now ?? this.options.now?.() ?? new Date(),
    });
  }

  async materializeDue(now?: Date): Promise<number> {
    return materializeDueSimulatorEvents(this.db, now ?? this.options.now?.() ?? new Date());
  }

  async countTransfers(): Promise<number> {
    const rows = await this.db.select({ count: sql<number>`count(*)::int` }).from(simulatorTransfers);
    return rows[0]?.count ?? 0;
  }

  private async clearAutoSchedule(railReference: string): Promise<void> {
    await this.db
      .update(simulatorTransfers)
      .set({ autoOutcome: null, deliverAt: null })
      .where(eq(simulatorTransfers.railReference, railReference));
  }

  private async latestEvent(railReference: string) {
    const rows = await this.db
      .select()
      .from(simulatorEvents)
      .where(eq(simulatorEvents.railReference, railReference))
      .orderBy(desc(simulatorEvents.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }

  private async findExisting(transferId: string, idempotencyKey: string) {
    const rows = await this.db
      .select()
      .from(simulatorTransfers)
      .where(or(eq(simulatorTransfers.transferId, transferId), eq(simulatorTransfers.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  }

  private async findByTransfer(transferId: string, railReference: string | null) {
    if (railReference) {
      const byReference = await this.db
        .select()
        .from(simulatorTransfers)
        .where(eq(simulatorTransfers.railReference, railReference))
        .limit(1);
      if (byReference[0]) {
        return byReference[0];
      }
    }
    const byTransfer = await this.db
      .select()
      .from(simulatorTransfers)
      .where(eq(simulatorTransfers.transferId, transferId))
      .limit(1);
    return byTransfer[0] ?? null;
  }
}
