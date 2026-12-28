import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { RailGateway, RailSubmitResult, RailSubmitTransfer } from "../../services/ports";
import type { Database } from "../db/client";
import { simulatorTransfers } from "../db/schema";

export interface LocalCanadianRailSimulatorOptions {
  rejectSubmissions?: boolean;
}

export function deterministicRailReference(transferId: string): string {
  const digest = createHash("sha256").update(transferId, "utf8").digest("hex").slice(0, 16);
  return `sim_${digest}`;
}

export class LocalCanadianRailSimulator implements RailGateway {
  constructor(
    private readonly db: Database,
    private readonly options: LocalCanadianRailSimulatorOptions = {},
  ) {}

  async submit(transfer: RailSubmitTransfer, idempotencyKey: string): Promise<RailSubmitResult> {
    void idempotencyKey;
    if (this.options.rejectSubmissions) {
      throw new Error("simulator rejected the submission");
    }
    if (transfer.rail !== "eft" && transfer.rail !== "interac") {
      throw new Error("simulator accepts eft and interac transfers only");
    }

    const existing = await this.db
      .select()
      .from(simulatorTransfers)
      .where(eq(simulatorTransfers.transferId, transfer.id))
      .limit(1);
    if (existing[0]) {
      return { railReference: existing[0].railReference, status: "pending" };
    }

    const railReference = deterministicRailReference(transfer.id);
    try {
      await this.db.insert(simulatorTransfers).values({
        railReference,
        transferId: transfer.id,
        rail: transfer.rail,
        direction: transfer.direction,
        state: "accepted",
        autoOutcome: null,
        deliverAt: null,
        createdAt: new Date(),
      });
    } catch (error) {
      const raced = await this.db
        .select()
        .from(simulatorTransfers)
        .where(eq(simulatorTransfers.transferId, transfer.id))
        .limit(1);
      if (raced[0]) {
        return { railReference: raced[0].railReference, status: "pending" };
      }
      throw error;
    }

    return { railReference, status: "pending" };
  }

  async countTransfers(): Promise<number> {
    const rows = await this.db.select({ count: sql<number>`count(*)::int` }).from(simulatorTransfers);
    return rows[0]?.count ?? 0;
  }
}
