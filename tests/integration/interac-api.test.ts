import { afterEach, describe, expect, it } from "vitest";
import { GET as getLedger } from "@/app/api/ledger/route";
import { SYSTEM_ACCOUNT_IDS } from "@/domain/ledger";
import { createServices } from "@/infra/container";
import { getPool } from "@/infra/db/client";
import { DrizzleTransferRepository } from "@/infra/db/repositories";
import {
  accountById,
  assertLedgerInvariants,
  cancelTransfer,
  countRows,
  eftCreditBody,
  interacCreditBody,
  postJson,
} from "./helpers";

afterEach(async () => {
  delete process.env.SIM_REJECT_SUBMISSIONS;
  process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS = "60000";
  process.env.SIM_INTERAC_EXPIRY_MS = "60000";
  await assertLedgerInvariants();
});

async function simulatorRow(transferId: string) {
  const pool = getPool();
  const result = await pool.query<{
    rail_reference: string;
    state: string;
    auto_outcome: string | null;
    deliver_at: Date | null;
    created_at: Date;
    idempotency_key: string;
  }>(
    `SELECT rail_reference, state, auto_outcome, deliver_at, created_at, idempotency_key
     FROM simulator_transfers
     WHERE transfer_id = $1`,
    [transferId],
  );
  return result.rows[0] ?? null;
}

async function transferRow(transferId: string) {
  const pool = getPool();
  const result = await pool.query<{
    status: string;
    interac_delivery_mode: string | null;
    counterparty_email: string | null;
    counterparty_phone: string | null;
    rail_reference: string | null;
  }>(
    `SELECT status, interac_delivery_mode, counterparty_email, counterparty_phone, rail_reference
     FROM transfers WHERE id = $1`,
    [transferId],
  );
  return result.rows[0] ?? null;
}

describe("AC-3.1 Interac credit by email or mobile", () => {
  it("AC-3.1 Interac credit by valid email returns 201 pending with a sys_interac_clearing hold", async () => {
    const before = await accountById("acct_payroll");
    const beforeSim = await countRows("simulator_transfers");
    const beforeTransfers = await countRows("transfers");

    const response = await postJson(interacCreditBody({ amountCents: 4000 }), "ac-3-1-email");
    expect(response.status).toBe(201);
    expect(response.json.status).toBe("pending");
    expect(typeof response.json.railReference).toBe("string");
    expect(String(response.json.railReference).startsWith("sim_")).toBe(true);

    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(before.availableCents - 4000);
    expect(after.pendingOutCents).toBe(before.pendingOutCents + 4000);
    expect(after.postedCents).toBe(before.postedCents);

    const ledger = await getLedger(
      new Request(`http://localhost/api/ledger?transferId=${String(response.json.id)}`),
    );
    const ledgerBody = (await ledger.json()) as {
      transactions: Array<{
        kind: string;
        entries: Array<{ accountId: string; direction: string; layer: string; amountCents: number }>;
      }>;
    };
    const hold = ledgerBody.transactions.find((transaction) => transaction.kind === "hold");
    expect(hold).toBeDefined();
    expect(hold!.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: "acct_payroll",
          direction: "debit",
          layer: "pending_out",
          amountCents: 4000,
        }),
        expect.objectContaining({
          accountId: SYSTEM_ACCOUNT_IDS.interacClearing,
          direction: "credit",
          layer: "pending_out",
          amountCents: 4000,
        }),
      ]),
    );

    expect(await countRows("simulator_transfers")).toBe(beforeSim + 1);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
    const stored = await transferRow(String(response.json.id));
    expect(stored?.counterparty_email).toBe("recipient@example.com");
    expect(stored?.rail_reference).toBe(response.json.railReference);
  });

  it("AC-3.1 Interac credit by 10-digit mobile succeeds the same way", async () => {
    const before = await accountById("acct_reserve");
    const response = await postJson(
      interacCreditBody({
        sourceAccountId: "acct_reserve",
        amountCents: 2200,
        counterparty: { name: "Demo Recipient", mobile: "4165550100" },
      }),
      "ac-3-1-mobile",
    );
    expect(response.status).toBe(201);
    expect(response.json.status).toBe("pending");
    expect(response.json.railReference).toBeTruthy();

    const after = await accountById("acct_reserve");
    expect(after.availableCents).toBe(before.availableCents - 2200);
    expect(after.pendingOutCents).toBe(before.pendingOutCents + 2200);
    const stored = await transferRow(String(response.json.id));
    expect(stored?.counterparty_phone).toBe("4165550100");
  });

  it("AC-3.1 accepts a valid mobile when email is an empty string", async () => {
    const response = await postJson(
      interacCreditBody({
        amountCents: 1600,
        counterparty: { name: "Demo Recipient", email: "", mobile: "4165550199" },
      }),
      "ac-3-1-blank-email-mobile",
    );
    expect(response.status).toBe(201);
    expect(response.json.status).toBe("pending");
    const stored = await transferRow(String(response.json.id));
    expect(stored?.counterparty_phone).toBe("4165550199");
    expect(stored?.counterparty_email).toBeNull();
  });

  it("AC-3.1 Interac credit by +1 mobile succeeds the same way", async () => {
    const before = await accountById("acct_reserve");
    const response = await postJson(
      interacCreditBody({
        sourceAccountId: "acct_reserve",
        amountCents: 1800,
        counterparty: { name: "Demo Recipient", mobile: "+14165550100" },
      }),
      "ac-3-1-mobile-plus1",
    );
    expect(response.status).toBe(201);
    expect(response.json.status).toBe("pending");
    const after = await accountById("acct_reserve");
    expect(after.availableCents).toBe(before.availableCents - 1800);
    const stored = await transferRow(String(response.json.id));
    expect(stored?.counterparty_phone).toBe("+14165550100");
  });
});

describe("AC-3.2 Delivery modes", () => {
  it("AC-3.2 autodeposit is stored and the simulator schedules a deposited outcome", async () => {
    process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS = "15000";
    const response = await postJson(
      interacCreditBody({ amountCents: 2100, deliveryMode: "autodeposit" }),
      "ac-3-2-autodeposit",
    );
    expect(response.status).toBe(201);
    expect(response.json.deliveryMode).toBe("autodeposit");

    const stored = await transferRow(String(response.json.id));
    expect(stored?.interac_delivery_mode).toBe("autodeposit");

    const sim = await simulatorRow(String(response.json.id));
    expect(sim?.auto_outcome).toBe("deposited");
    expect(sim?.deliver_at).toBeTruthy();
    expect(sim?.state).toBe("scheduled");
    expect(sim!.deliver_at!.getTime() - sim!.created_at.getTime()).toBe(15000);
  });

  it("AC-3.2 omitted deliveryMode defaults to security_question and waits for trigger or expiry", async () => {
    process.env.SIM_INTERAC_EXPIRY_MS = "60000";
    const body = interacCreditBody({ amountCents: 2300 });
    delete body.deliveryMode;
    const response = await postJson(body, "ac-3-2-default-mode");
    expect(response.status).toBe(201);
    expect(response.json.deliveryMode).toBe("security_question");

    const stored = await transferRow(String(response.json.id));
    expect(stored?.interac_delivery_mode).toBe("security_question");

    const sim = await simulatorRow(String(response.json.id));
    expect(sim?.auto_outcome).toBe("expired");
    expect(sim?.deliver_at).toBeTruthy();
    expect(sim?.state).toBe("awaiting_recipient");
    expect(sim!.deliver_at!.getTime() - sim!.created_at.getTime()).toBe(60000);
  });
});

describe("AC-3.3 Interac validation", () => {
  it("AC-3.3 Interac debit returns 400 INTERAC_DEBIT_NOT_ALLOWED and writes nothing", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    const response = await postJson(interacCreditBody({ direction: "debit" }), "ac-3-3-debit");
    expect(response.status).toBe(400);
    expect((response.json.error as { code: string }).code).toBe("INTERAC_DEBIT_NOT_ALLOWED");

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });

  it("AC-3.3 missing or invalid email or mobile returns 400 and writes nothing", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    const missing = await postJson(
      interacCreditBody({ counterparty: { name: "Demo Recipient" } }),
      "ac-3-3-contact-missing",
    );
    expect(missing.status).toBe(400);
    expect(["INTERAC_CONTACT_REQUIRED", "VALIDATION_FAILED"]).toContain(
      (missing.json.error as { code: string }).code,
    );

    const badEmail = await postJson(
      interacCreditBody({ counterparty: { name: "Demo Recipient", email: "not-an-email" } }),
      "ac-3-3-bad-email",
    );
    expect(badEmail.status).toBe(400);
    expect(["INTERAC_CONTACT_REQUIRED", "VALIDATION_FAILED"]).toContain(
      (badEmail.json.error as { code: string }).code,
    );

    const badMobile = await postJson(
      interacCreditBody({ counterparty: { name: "Demo Recipient", mobile: "41655501" } }),
      "ac-3-3-bad-mobile",
    );
    expect(badMobile.status).toBe(400);
    expect(["INTERAC_CONTACT_REQUIRED", "VALIDATION_FAILED"]).toContain(
      (badMobile.json.error as { code: string }).code,
    );

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });

  it("AC-3.3 routing or account numbers on Interac return 400 VALIDATION_FAILED and write nothing", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    const routing = await postJson(
      interacCreditBody({
        counterparty: {
          name: "Demo Recipient",
          email: "recipient@example.com",
          routingNumber: "000494480",
        },
      }),
      "ac-3-3-routing",
    );
    expect(routing.status).toBe(400);
    expect((routing.json.error as { code: string }).code).toBe("VALIDATION_FAILED");

    const account = await postJson(
      interacCreditBody({
        counterparty: {
          name: "Demo Recipient",
          email: "recipient@example.com",
          accountNumber: "0001007",
        },
      }),
      "ac-3-3-account",
    );
    expect(account.status).toBe(400);
    expect((account.json.error as { code: string }).code).toBe("VALIDATION_FAILED");

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });

  it("AC-3.3 Interac amount above availableCents returns 422 INSUFFICIENT_FUNDS with no hold", async () => {
    const before = await accountById("acct_operating");
    const beforeEntries = await countRows("ledger_entries");
    const response = await postJson(
      interacCreditBody({ sourceAccountId: "acct_operating", amountCents: before.availableCents + 1 }),
      "ac-3-3-insufficient",
    );
    expect(response.status).toBe(422);
    expect((response.json.error as { code: string }).code).toBe("INSUFFICIENT_FUNDS");
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    const after = await accountById("acct_operating");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.pendingOutCents).toBe(before.pendingOutCents);
  });
});

describe("AC-3.4 Rail polymorphism regression", () => {
  it("AC-3.4 EFT invalid ca_cpa routing or missing/non-3-digit CPA code still returns 400 with nothing written", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    const routing = await postJson(
      eftCreditBody({
        counterparty: { name: "Demo Vendor", routingNumber: "00494480", accountNumber: "0001007" },
      }),
      "ac-3-4-routing",
    );
    expect(routing.status).toBe(400);
    expect((routing.json.error as { code: string }).code).toBe("INVALID_ROUTING_NUMBER");

    const missing = { ...eftCreditBody() };
    delete missing.cpaTransactionCode;
    const missingResponse = await postJson(missing, "ac-3-4-cpa-missing");
    expect(missingResponse.status).toBe(400);

    const shortCode = await postJson(eftCreditBody({ cpaTransactionCode: "20" }), "ac-3-4-cpa-short");
    expect(shortCode.status).toBe(400);

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });
});

describe("AC-3.5 Duplicate submissions", () => {
  it("AC-3.5 same key and body replay returns the original transfer with Idempotent-Replayed true", async () => {
    const body = interacCreditBody({ amountCents: 1700, sourceAccountId: "acct_reserve" });
    const first = await postJson(body, "ac-3-5-replay");
    expect(first.status).toBe(201);

    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    const replay = await postJson(body, "ac-3-5-replay");
    expect(replay.status).toBe(201);
    expect(replay.json).toEqual(first.json);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });

  it("AC-3.5 same key with a different body returns 409 IDEMPOTENCY_KEY_REUSED", async () => {
    const first = await postJson(interacCreditBody({ amountCents: 1750 }), "ac-3-5-reuse");
    expect(first.status).toBe(201);
    const reused = await postJson(interacCreditBody({ amountCents: 1751 }), "ac-3-5-reuse");
    expect(reused.status).toBe(409);
    expect((reused.json.error as { code: string }).code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("AC-3.5 renewing an idempotency lease keeps a live request from losing the key", async () => {
    const { idempotency } = createServices();
    const key = "ac-3-5-lease-renew";
    await idempotency.tryReserve(key, "lease-hash", new Date());
    expect(await idempotency.tryAcquire(key)).toBe(true);

    const pool = getPool();
    await pool.query(`UPDATE idempotency_keys SET lease_expires_at = now() - interval '1 second' WHERE key = $1`, [
      key,
    ]);
    expect(await idempotency.renew(key)).toBe(true);

    const other = createServices().idempotency;
    expect(await other.tryAcquire(key)).toBe(false);
    await idempotency.release(key);
    expect(await other.tryAcquire(key)).toBe(true);
    await other.release(key);
  });

  it("AC-3.5 a late lease renewal cannot reacquire a released Idempotency-Key", async () => {
    const { idempotency } = createServices();
    const key = "ac-3-5-lease-late-renew";
    await idempotency.tryReserve(key, "lease-hash", new Date());
    expect(await idempotency.tryAcquire(key)).toBe(true);

    const renewing = idempotency.renew(key);
    await idempotency.release(key);
    await renewing;

    const other = createServices().idempotency;
    expect(await other.tryAcquire(key)).toBe(true);
    await other.release(key);
  });

  it("AC-3.5 concurrent identical Interac requests share one hold and one simulator submission", async () => {
    const body = interacCreditBody({ amountCents: 1650, sourceAccountId: "acct_reserve" });
    const before = await accountById("acct_reserve");
    const beforeTransfers = await countRows("transfers");
    const beforeSim = await countRows("simulator_transfers");

    const [left, right] = await Promise.all([
      postJson(body, "ac-3-5-concurrent-same-key"),
      postJson(body, "ac-3-5-concurrent-same-key"),
    ]);

    const successes = [left, right].filter((result) => result.status === 201);
    expect(successes.length).toBeGreaterThanOrEqual(1);
    expect([left.status, right.status].every((status) => status === 201 || status === 409)).toBe(true);
    const transferId = successes[0]!.json.id;
    expect(successes.every((result) => result.json.id === transferId)).toBe(true);

    const after = await accountById("acct_reserve");
    expect(after.availableCents).toBe(before.availableCents - 1650);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
    expect(await countRows("simulator_transfers")).toBe(beforeSim + 1);

    const pool = getPool();
    const holds = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_transactions WHERE kind = 'hold' AND transfer_id = $1`,
      [transferId],
    );
    expect(Number(holds.rows[0]?.count ?? 0)).toBe(1);
  });

  it("AC-3.5 retry after rail-reference persist failure recovers the original Interac transfer", async () => {
    const originalUpdate = DrizzleTransferRepository.prototype.update;
    DrizzleTransferRepository.prototype.update = async () => {
      throw new Error("simulated rail reference persist failure");
    };

    const body = interacCreditBody({ amountCents: 1600, sourceAccountId: "acct_reserve" });
    const before = await accountById("acct_reserve");
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    let first;
    try {
      first = await postJson(body, "ac-3-5-persist-recover");
    } finally {
      DrizzleTransferRepository.prototype.update = originalUpdate;
    }

    expect(first.status).toBe(500);
    expect((first.json.error as { code: string }).code).toBe("RAIL_REFERENCE_PERSIST_FAILED");

    const pending = await accountById("acct_reserve");
    expect(pending.availableCents).toBe(before.availableCents - 1600);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
    expect(await countRows("ledger_entries")).toBe(beforeEntries + 2);

    const retry = await postJson(body, "ac-3-5-persist-recover");
    expect(retry.status).toBe(201);
    expect(retry.json.status).toBe("pending");
    expect(typeof retry.json.railReference).toBe("string");
    expect(retry.headers.get("Idempotent-Replayed")).toBe("true");

    const replay = await postJson(body, "ac-3-5-persist-recover");
    expect(replay.status).toBe(201);
    expect(replay.json).toEqual(retry.json);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");

    const after = await accountById("acct_reserve");
    expect(after.availableCents).toBe(before.availableCents - 1600);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
    expect(await countRows("ledger_entries")).toBe(beforeEntries + 2);

    const pool = getPool();
    const holds = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_transactions WHERE kind = 'hold' AND transfer_id = $1`,
      [retry.json.id],
    );
    expect(Number(holds.rows[0]?.count ?? 0)).toBe(1);
    const sim = await simulatorRow(String(retry.json.id));
    expect(sim?.rail_reference).toBe(retry.json.railReference);
  });

  it("AC-3.5 simulator receiving the same idempotency key twice returns the same railReference", async () => {
    const created = await postJson(interacCreditBody({ amountCents: 1850 }), "ac-3-5-rail-key");
    expect(created.status).toBe(201);
    const { rails } = createServices();
    const again = await rails.submit(
      {
        id: "tr_different_interac_id",
        rail: "interac",
        direction: "credit",
        amountCents: 1850,
        currency: "CAD",
        deliveryMode: "security_question",
      },
      "ac-3-5-rail-key",
    );
    expect(again.railReference).toBe(created.json.railReference);
    const pool = getPool();
    const rows = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM simulator_transfers WHERE idempotency_key = $1`,
      ["ac-3-5-rail-key"],
    );
    expect(Number(rows.rows[0]?.count ?? 0)).toBe(1);
  });
});

describe("AC-3.6 Cancel a pending Interac transfer", () => {
  it("AC-3.6 cancel marks the transfer cancelled, releases the hold, and stops scheduled delivery", async () => {
    const before = await accountById("acct_payroll");
    const created = await postJson(
      interacCreditBody({ amountCents: 2600, deliveryMode: "autodeposit" }),
      "ac-3-6-cancel",
    );
    expect(created.status).toBe(201);
    const held = await accountById("acct_payroll");
    expect(held.availableCents).toBe(before.availableCents - 2600);

    const cancelled = await cancelTransfer(String(created.json.id));
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.status).toBe("cancelled");

    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.pendingOutCents).toBe(before.pendingOutCents);
    expect(after.postedCents).toBe(before.postedCents);

    const stored = await transferRow(String(created.json.id));
    expect(stored?.status).toBe("cancelled");

    const sim = await simulatorRow(String(created.json.id));
    expect(sim?.state).toBe("cancelled");
    expect(sim?.auto_outcome).toBeNull();
    expect(sim?.deliver_at).toBeNull();

    const ledger = await getLedger(
      new Request(`http://localhost/api/ledger?transferId=${String(created.json.id)}`),
    );
    const ledgerBody = (await ledger.json()) as {
      transactions: Array<{ kind: string }>;
    };
    expect(ledgerBody.transactions.some((transaction) => transaction.kind === "hold_release")).toBe(true);
  });

  it("AC-3.6 cancel on a non-pending transfer returns 409 TRANSFER_NOT_PENDING and leaves balances unchanged", async () => {
    const created = await postJson(interacCreditBody({ amountCents: 1900 }), "ac-3-6-already-cancelled");
    expect(created.status).toBe(201);
    const first = await cancelTransfer(String(created.json.id));
    expect(first.status).toBe(200);

    const before = await accountById("acct_payroll");
    const beforeEntries = await countRows("ledger_entries");
    const second = await cancelTransfer(String(created.json.id));
    expect(second.status).toBe(409);
    expect((second.json.error as { code: string }).code).toBe("TRANSFER_NOT_PENDING");

    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.pendingOutCents).toBe(before.pendingOutCents);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
  });

  it("AC-3.6 concurrent cancels release the hold exactly once", async () => {
    const before = await accountById("acct_reserve");
    const created = await postJson(
      interacCreditBody({ sourceAccountId: "acct_reserve", amountCents: 2400 }),
      "ac-3-6-concurrent-cancel",
    );
    expect(created.status).toBe(201);

    const [left, right] = await Promise.all([
      cancelTransfer(String(created.json.id)),
      cancelTransfer(String(created.json.id)),
    ]);
    const statuses = [left.status, right.status].sort();
    expect(statuses).toEqual([200, 409]);
    const conflict = left.status === 409 ? left : right;
    expect((conflict.json.error as { code: string }).code).toBe("TRANSFER_NOT_PENDING");

    const after = await accountById("acct_reserve");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.pendingOutCents).toBe(before.pendingOutCents);

    const pool = getPool();
    const releases = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_transactions WHERE transfer_id = $1 AND kind = 'hold_release'`,
      [created.json.id],
    );
    expect(Number(releases.rows[0]?.count ?? 0)).toBe(1);
  });

  it("AC-3.6 retrying cancel on an already cancelled transfer still stops simulator delivery", async () => {
    const created = await postJson(
      interacCreditBody({ amountCents: 1750, deliveryMode: "autodeposit" }),
      "ac-3-6-cancel-retry",
    );
    expect(created.status).toBe(201);
    const first = await cancelTransfer(String(created.json.id));
    expect(first.status).toBe(200);

    const retry = await cancelTransfer(String(created.json.id));
    expect(retry.status).toBe(409);
    expect((retry.json.error as { code: string }).code).toBe("TRANSFER_NOT_PENDING");

    const sim = await simulatorRow(String(created.json.id));
    expect(sim?.state).toBe("cancelled");
    expect(sim?.auto_outcome).toBeNull();
    expect(sim?.deliver_at).toBeNull();
  });

  it("AC-3.6 simulator cancel before submit leaves no live scheduled delivery", async () => {
    const { rails } = createServices();
    await rails.cancel({ transferId: "tr_cancel_before_submit", railReference: null });
    const submitted = await rails.submit(
      {
        id: "tr_cancel_before_submit",
        rail: "interac",
        direction: "credit",
        amountCents: 1100,
        currency: "CAD",
        deliveryMode: "autodeposit",
      },
      "ac-3-6-cancel-before-submit",
    );
    expect(submitted.railReference).toBeTruthy();
    const sim = await simulatorRow("tr_cancel_before_submit");
    expect(sim?.state).toBe("cancelled");
    expect(sim?.auto_outcome).toBeNull();
    expect(sim?.deliver_at).toBeNull();
  });

  it("AC-3.6 cancel then a late deposited outcome leaves status and balances unchanged", async () => {
    const before = await accountById("acct_payroll");
    const created = await postJson(
      interacCreditBody({ amountCents: 1550, deliveryMode: "autodeposit" }),
      "ac-3-6-late-outcome",
    );
    expect(created.status).toBe(201);
    const cancelled = await cancelTransfer(String(created.json.id));
    expect(cancelled.status).toBe(200);

    const afterCancel = await accountById("acct_payroll");
    const beforeEntries = await countRows("ledger_entries");
    const { transferService, rails } = createServices();
    const late = await transferService.applyOutcome({
      transferId: String(created.json.id),
      outcome: "deposited",
    });
    expect(late.applied).toBe(false);
    expect(late.transfer.status).toBe("cancelled");

    await rails.cancel({
      transferId: String(created.json.id),
      railReference: String(created.json.railReference),
    });

    const stored = await transferRow(String(created.json.id));
    expect(stored?.status).toBe("cancelled");
    const afterLate = await accountById("acct_payroll");
    expect(afterLate.availableCents).toBe(afterCancel.availableCents);
    expect(afterLate.pendingOutCents).toBe(afterCancel.pendingOutCents);
    expect(afterLate.postedCents).toBe(before.postedCents);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);

    const sim = await simulatorRow(String(created.json.id));
    expect(sim?.state).toBe("cancelled");
    expect(sim?.auto_outcome).toBeNull();
    expect(sim?.deliver_at).toBeNull();
  });

  it("AC-3.6 cancel on EFT or Book returns 409 CANCEL_NOT_SUPPORTED_FOR_RAIL", async () => {
    const eft = await postJson(eftCreditBody({ amountCents: 1250 }), "ac-3-6-cancel-eft");
    expect(eft.status).toBe(201);
    const eftCancel = await cancelTransfer(String(eft.json.id));
    expect(eftCancel.status).toBe(409);
    expect((eftCancel.json.error as { code: string }).code).toBe("CANCEL_NOT_SUPPORTED_FOR_RAIL");

    const book = await postJson(
      {
        rail: "book",
        amountCents: 1100,
        currency: "CAD",
        sourceAccountId: "acct_payroll",
        destinationAccountId: "acct_reserve",
      },
      "ac-3-6-cancel-book",
    );
    expect(book.status).toBe(201);
    const bookCancel = await cancelTransfer(String(book.json.id));
    expect(bookCancel.status).toBe(409);
    expect((bookCancel.json.error as { code: string }).code).toBe("CANCEL_NOT_SUPPORTED_FOR_RAIL");
  });

  it("AC-3.6 twelve concurrent cancels yield one 200 and eleven 409 with one hold release", async () => {
    const before = await accountById("acct_payroll");
    const created = await postJson(interacCreditBody({ amountCents: 1450 }), "ac-3-6-twelve-cancels");
    expect(created.status).toBe(201);

    const results = await Promise.all(
      Array.from({ length: 12 }, () => cancelTransfer(String(created.json.id))),
    );
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(results.filter((result) => result.status === 409)).toHaveLength(11);
    expect(
      results
        .filter((result) => result.status === 409)
        .every((result) => (result.json.error as { code: string }).code === "TRANSFER_NOT_PENDING"),
    ).toBe(true);

    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.availableCents).toBeGreaterThanOrEqual(0);

    const pool = getPool();
    const releases = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_transactions WHERE transfer_id = $1 AND kind = 'hold_release'`,
      [created.json.id],
    );
    expect(Number(releases.rows[0]?.count ?? 0)).toBe(1);
  });
});

describe("AC-3.3 concurrent Interac overdraft", () => {
  it("AC-3.3 twelve parallel full-balance Interac credits yield one 201 and eleven 422", async () => {
    const before = await accountById("acct_payroll");
    expect(before.availableCents).toBeGreaterThan(0);
    const amountCents = before.availableCents;
    const beforeTransfers = await countRows("transfers");

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        postJson(
          interacCreditBody({ sourceAccountId: "acct_payroll", amountCents }),
          `ac-3-3-interac-race-${index}`,
        ),
      ),
    );

    const created = results.filter((result) => result.status === 201);
    const rejected = results.filter((result) => result.status === 422);
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(11);
    expect(rejected.every((result) => (result.json.error as { code: string }).code === "INSUFFICIENT_FUNDS")).toBe(
      true,
    );

    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(0);
    expect(after.availableCents).toBeGreaterThanOrEqual(0);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);

    const pool = getPool();
    const holds = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_transactions WHERE kind = 'hold' AND transfer_id = $1`,
      [created[0]!.json.id],
    );
    expect(Number(holds.rows[0]?.count ?? 0)).toBe(1);
  });
});

describe("AC-3.7 Ledger invariants", () => {
  it("AC-3.7 every Interac scenario leaves ledger transactions balanced and derived CAD balances correct", async () => {
    await assertLedgerInvariants();
  });
});
