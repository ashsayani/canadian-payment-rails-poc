import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { newId } from "../db/ids";
import { simulatorDeliveries, simulatorEvents, simulatorTransfers } from "../db/schema";
import { signRailWebhook } from "./signer";

const CLAIM_LIMIT = 25;
const CLAIM_LEASE_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;

export interface DeliverDueEventsOptions {
  db: Database;
  now?: () => Date;
  webhookBaseUrl?: string;
  webhookSecret?: string;
  fetchImpl?: typeof fetch;
}

function webhookUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, "")}/api/webhooks/rail`;
}

export function resolveWebhookBaseUrl(): string {
  if (process.env.WEBHOOK_BASE_URL) {
    return process.env.WEBHOOK_BASE_URL;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return `http://127.0.0.1:${process.env.PORT ?? "3000"}`;
}

function backoffMs(attempt: number): number {
  const exp = Math.min(MAX_BACKOFF_MS, 250 * 2 ** Math.max(0, attempt - 1));
  return exp;
}

export async function materializeDueSimulatorEvents(db: Database, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx.execute(sql`
      SELECT rail_reference, transfer_id, rail, direction, auto_outcome, amount_cents
      FROM simulator_transfers
      WHERE deliver_at IS NOT NULL
        AND deliver_at <= ${now}
        AND auto_outcome IS NOT NULL
        AND state <> 'cancelled'
      FOR UPDATE SKIP LOCKED
    `);

    let created = 0;
    for (const row of due.rows as Array<{
      rail_reference: string;
      transfer_id: string;
      rail: string;
      direction: string;
      auto_outcome: string;
      amount_cents: number | string;
    }>) {
      const eventId = `evt_${row.rail_reference}_${row.auto_outcome}`;
      const payload = JSON.stringify({
        event: row.auto_outcome,
        data: {
          railReference: row.rail_reference,
          transferId: row.transfer_id,
          rail: row.rail,
          direction: row.direction,
          amountCents: Number(row.amount_cents),
          currency: "CAD",
        },
      });
      const inserted = await tx
        .insert(simulatorEvents)
        .values({
          eventId,
          railReference: row.rail_reference,
          eventName: row.auto_outcome,
          payload,
          createdAt: now,
          deliverAt: now,
          nextAttemptAt: now,
          status: "pending",
          signatureMode: "valid",
          attemptCount: 0,
        })
        .onConflictDoNothing()
        .returning({ eventId: simulatorEvents.eventId });
      if (inserted[0]) {
        created += 1;
      }
      await tx
        .update(simulatorTransfers)
        .set({ autoOutcome: null, deliverAt: null, state: row.auto_outcome })
        .where(eq(simulatorTransfers.railReference, row.rail_reference));
    }
    return created;
  });
}

function deliverySucceeded(signatureMode: string, responseStatus: number | null): boolean {
  if (responseStatus === null) {
    return false;
  }
  if (signatureMode === "invalid") {
    return responseStatus === 401 || (responseStatus >= 200 && responseStatus < 300);
  }
  return responseStatus >= 200 && responseStatus < 300;
}

async function claimDueEvents(db: Database, now: Date) {
  const leaseExpiry = new Date(now.getTime() - CLAIM_LEASE_MS);
  return db.transaction(async (tx) => {
    return tx.execute(sql`
      UPDATE simulator_events
      SET status = 'delivering',
          claimed_at = ${now},
          attempt_count = attempt_count + 1
      WHERE event_id IN (
        SELECT event_id
        FROM simulator_events
        WHERE (
          (status = 'pending' AND next_attempt_at <= ${now})
          OR (status = 'delivering' AND claimed_at IS NOT NULL AND claimed_at <= ${leaseExpiry})
        )
        ORDER BY next_attempt_at, event_id
        FOR UPDATE SKIP LOCKED
        LIMIT ${CLAIM_LIMIT}
      )
      RETURNING event_id, payload, signature_mode, attempt_count
    `);
  });
}

export async function deliverDueEvents(options: DeliverDueEventsOptions): Promise<{ delivered: number }> {
  const now = options.now?.() ?? new Date();
  await materializeDueSimulatorEvents(options.db, now);

  const secret = options.webhookSecret ?? process.env.RAIL_WEBHOOK_SECRET ?? "";
  const baseUrl = options.webhookBaseUrl ?? resolveWebhookBaseUrl();
  const fetchImpl = options.fetchImpl ?? fetch;
  let delivered = 0;

  for (let pass = 0; pass < 20; pass += 1) {
    const claimed = await claimDueEvents(options.db, now);
    const rows = claimed.rows as Array<{
      event_id: string;
      payload: string;
      signature_mode: string;
      attempt_count: number;
    }>;
    if (rows.length === 0) {
      break;
    }

    for (const row of rows) {
      const deliveryId = newId("dlv");
      const signingSecret = row.signature_mode === "invalid" ? `${secret}:invalid` : secret;
      const signature = signRailWebhook(row.payload, signingSecret || "missing-secret");
      let responseStatus: number | null = null;
      try {
        const response = await fetchImpl(webhookUrl(baseUrl), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-signature": signature,
            "x-event-id": row.event_id,
            "x-delivery-id": deliveryId,
            "x-event-time": now.toISOString(),
          },
          body: row.payload,
        });
        responseStatus = response.status;
      } catch {
        responseStatus = null;
      }

      await options.db.insert(simulatorDeliveries).values({
        id: deliveryId,
        eventId: row.event_id,
        attempt: row.attempt_count,
        signatureMode: row.signature_mode === "invalid" ? "invalid" : "valid",
        responseStatus,
        deliveredAt: now,
      });

      if (deliverySucceeded(row.signature_mode, responseStatus)) {
        await options.db
          .update(simulatorEvents)
          .set({ status: "delivered", claimedAt: null })
          .where(eq(simulatorEvents.eventId, row.event_id));
        delivered += 1;
      } else {
        const nextAttemptAt = new Date(now.getTime() + backoffMs(row.attempt_count));
        await options.db
          .update(simulatorEvents)
          .set({ status: "pending", claimedAt: null, nextAttemptAt })
          .where(and(eq(simulatorEvents.eventId, row.event_id), eq(simulatorEvents.status, "delivering")));
      }
    }

    if (rows.length < CLAIM_LIMIT) {
      break;
    }
  }

  return { delivered };
}
