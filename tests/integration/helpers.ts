import { GET as getAccounts } from "@/app/api/accounts/route";
import { GET as cronDeliver } from "@/app/api/cron/deliver-events/route";
import { GET as getSimulatorEvents, POST as postSimulatorEvents } from "@/app/api/simulator/events/route";
import { POST as postTransfer } from "@/app/api/transfers/route";
import { POST as postCancel } from "@/app/api/transfers/[id]/cancel/route";
import { POST as postWebhook } from "@/app/api/webhooks/rail/route";
import { deriveAccountBalances } from "@/domain/ledger";
import { getPool } from "@/infra/db/client";
import { deliverDueSimulatorEvents } from "@/infra/rail-simulator/schedule-delivery";
import { signRailWebhook } from "@/infra/rail-simulator/signer";

export interface AccountSnapshot {
  id: string;
  postedCents: number;
  availableCents: number;
  pendingOutCents: number;
  pendingInCents: number;
}

export async function postJson(
  body: unknown,
  idempotencyKey?: string | null,
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const headers = new Headers({ "content-type": "application/json" });
  if (idempotencyKey) {
    headers.set("idempotency-key", idempotencyKey);
  }
  const response = await postTransfer(
    new Request("http://localhost/api/transfers", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    headers: response.headers,
    json: (await response.json()) as Record<string, unknown>,
  };
}

export async function cancelTransfer(
  transferId: string,
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const response = await postCancel(new Request(`http://localhost/api/transfers/${transferId}/cancel`, { method: "POST" }), {
    params: Promise.resolve({ id: transferId }),
  });
  return {
    status: response.status,
    headers: response.headers,
    json: (await response.json()) as Record<string, unknown>,
  };
}

export async function readAccounts(): Promise<AccountSnapshot[]> {
  const response = await getAccounts();
  const body = (await response.json()) as { accounts: AccountSnapshot[] };
  return body.accounts;
}

export async function accountById(id: string): Promise<AccountSnapshot> {
  const accounts = await readAccounts();
  const account = accounts.find((item) => item.id === id);
  if (!account) {
    throw new Error(`account ${id} was not returned by GET /api/accounts`);
  }
  return account;
}

export async function countRows(table: string): Promise<number> {
  const pool = getPool();
  const result = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table}`);
  return Number(result.rows[0]?.count ?? 0);
}

export async function assertLedgerInvariants(): Promise<void> {
  const pool = getPool();
  const transactions = await pool.query<{
    id: string;
    layer: string;
    debit: string;
    credit: string;
  }>(
    `SELECT lt.id,
            le.layer,
            COALESCE(SUM(CASE WHEN le.direction = 'debit' THEN le.amount_cents ELSE 0 END), 0)::text AS debit,
            COALESCE(SUM(CASE WHEN le.direction = 'credit' THEN le.amount_cents ELSE 0 END), 0)::text AS credit
     FROM ledger_transactions lt
     JOIN ledger_entries le ON le.ledger_transaction_id = lt.id
     GROUP BY lt.id, le.layer`,
  );

  for (const row of transactions.rows) {
    if (row.debit !== row.credit) {
      throw new Error(
        `ledger transaction ${row.id} is unbalanced in ${row.layer}: ${row.debit} !== ${row.credit}`,
      );
    }
  }

  const accounts = await readAccounts();
  for (const account of accounts) {
    const entries = await pool.query<{ direction: string; layer: string; amount_cents: string }>(
      `SELECT direction, layer, amount_cents::text
       FROM ledger_entries
       WHERE account_id = $1`,
      [account.id],
    );
    const derived = deriveAccountBalances(
      entries.rows.map((row) => ({
        direction: row.direction as "debit" | "credit",
        layer: row.layer as "posted" | "pending_out" | "pending_in",
        amountCents: Number(row.amount_cents),
      })),
    );
    if (
      derived.postedCents !== account.postedCents ||
      derived.availableCents !== account.availableCents ||
      derived.pendingOutCents !== account.pendingOutCents ||
      derived.pendingInCents !== account.pendingInCents
    ) {
      throw new Error(`derived balances for ${account.id} do not match GET /api/accounts`);
    }
    if (account.availableCents !== account.postedCents - account.pendingOutCents) {
      throw new Error(`availableCents for ${account.id} is not postedCents - pendingOutCents`);
    }
  }
}

export function eftCreditBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rail: "eft",
    direction: "credit",
    amountCents: 4000,
    currency: "CAD",
    sourceAccountId: "acct_payroll",
    cpaTransactionCode: "450",
    counterparty: {
      name: "Demo Vendor",
      routingNumber: "000494480",
      accountNumber: "0001007",
    },
    ...overrides,
  };
}

export function interacCreditBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rail: "interac",
    direction: "credit",
    amountCents: 3000,
    currency: "CAD",
    sourceAccountId: "acct_payroll",
    counterparty: {
      name: "Demo Recipient",
      email: "recipient@example.com",
    },
    ...overrides,
  };
}

export async function postWebhookRaw(input: {
  body: string;
  eventId?: string | null;
  signature?: string | null;
}): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers = new Headers({ "content-type": "application/json" });
  if (input.eventId) {
    headers.set("x-event-id", input.eventId);
  }
  if (input.signature) {
    headers.set("x-signature", input.signature);
  }
  const response = await postWebhook(
    new Request("http://localhost/api/webhooks/rail", {
      method: "POST",
      headers,
      body: input.body,
    }),
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

export async function postSignedWebhook(
  payload: Record<string, unknown>,
  eventId: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const body = JSON.stringify(payload);
  return postWebhookRaw({
    body,
    eventId,
    signature: signRailWebhook(body, process.env.RAIL_WEBHOOK_SECRET ?? ""),
  });
}

export async function triggerSimulator(
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await postSimulatorEvents(
    new Request("http://localhost/api/simulator/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

export async function listSimulatorEvents(): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await getSimulatorEvents();
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

export async function deliverDue(): Promise<void> {
  await deliverDueSimulatorEvents();
}

export async function cronDeliverEvents(
  authorization?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers = new Headers();
  if (authorization) {
    headers.set("authorization", authorization);
  }
  const response = await cronDeliver(
    new Request("http://localhost/api/cron/deliver-events", { method: "GET", headers }),
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

export async function transferStatus(transferId: string): Promise<{
  status: string;
  return_code: string | null;
  rail_reference: string | null;
}> {
  const pool = getPool();
  const result = await pool.query<{ status: string; return_code: string | null; rail_reference: string | null }>(
    `SELECT status, return_code, rail_reference FROM transfers WHERE id = $1`,
    [transferId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(`transfer ${transferId} was not found`);
  }
  return row;
}

export async function countLedgerKinds(transferId: string, kind: string): Promise<number> {
  const pool = getPool();
  const result = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ledger_transactions WHERE transfer_id = $1 AND kind = $2`,
    [transferId, kind],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export function eftDebitBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rail: "eft",
    direction: "debit",
    amountCents: 2500,
    currency: "CAD",
    sourceAccountId: "acct_reserve",
    cpaTransactionCode: "200",
    counterparty: {
      name: "Demo Payer",
      routingNumber: "000494480",
      accountNumber: "0001007",
    },
    ...overrides,
  };
}
