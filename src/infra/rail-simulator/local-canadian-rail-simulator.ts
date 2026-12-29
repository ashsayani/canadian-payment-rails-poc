import { createHash } from "node:crypto";
import { eq, or, sql } from "drizzle-orm";
import type {
  InteracDeliveryMode,
  RailCancelTransfer,
  RailGateway,
  RailSubmitResult,
  RailSubmitTransfer,
} from "../../services/ports";
import type { Database } from "../db/client";
import { simulatorTransfers } from "../db/schema";

export interface LocalCanadianRailSimulatorOptions {
  rejectSubmissions?: boolean;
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
  if (transfer.rail !== "interac") {
    return { autoOutcome: null, deliverAt: null, state: "accepted" };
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

export class LocalCanadianRailSimulator implements RailGateway {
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
    await this.cancel({ transferId, railReference: null });
  }

  async cancel(transfer: RailCancelTransfer): Promise<void> {
    const existing = await this.findByTransfer(transfer.transferId, transfer.railReference);
    if (existing) {
      if (existing.state === "cancelled") {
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

  async countTransfers(): Promise<number> {
    const rows = await this.db.select({ count: sql<number>`count(*)::int` }).from(simulatorTransfers);
    return rows[0]?.count ?? 0;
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
