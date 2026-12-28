import { createHash } from "node:crypto";
import { eq, or, sql } from "drizzle-orm";
import type { RailGateway, RailSubmitResult, RailSubmitTransfer } from "../../services/ports";
import type { Database } from "../db/client";
import { simulatorTransfers } from "../db/schema";

export interface LocalCanadianRailSimulatorOptions {
  rejectSubmissions?: boolean;
}

export function deterministicRailReference(transferId: string, idempotencyKey: string): string {
  const digest = createHash("sha256")
    .update(`${transferId}:${idempotencyKey}`, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `sim_${digest}`;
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

    const railReference = deterministicRailReference(transfer.id, idempotencyKey);
    try {
      await this.db.insert(simulatorTransfers).values({
        railReference,
        transferId: transfer.id,
        idempotencyKey,
        rail: transfer.rail,
        direction: transfer.direction,
        state: "accepted",
        autoOutcome: null,
        deliverAt: null,
        createdAt: new Date(),
      });
    } catch (error) {
      const raced = await this.findExisting(transfer.id, idempotencyKey);
      if (raced) {
        return { railReference: raced.railReference, status: "pending" };
      }
      throw error;
    }

    return { railReference, status: "pending" };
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
}
