import { afterEach, describe, expect, it } from "vitest";
import { GET as getLedger } from "@/app/api/ledger/route";
import { SYSTEM_ACCOUNT_IDS } from "@/domain/ledger";
import { createServices } from "@/infra/container";
import { getPool } from "@/infra/db/client";
import {
  accountById,
  assertLedgerInvariants,
  countRows,
  eftCreditBody,
  eftDebitBody,
  postJson,
} from "./helpers";

afterEach(async () => {
  delete process.env.SIM_REJECT_SUBMISSIONS;
  await assertLedgerInvariants();
});

describe("AC-2.1 EFT credit origination", () => {
  it("AC-2.1 EFT credit origination returns 201 pending with a hold and one simulator row", async () => {
    const before = await accountById("acct_payroll");
    const beforeSim = await countRows("simulator_transfers");
    const beforeTransfers = await countRows("transfers");

    const response = await postJson(eftCreditBody({ amountCents: 4000 }), "ac-2-1-eft-credit");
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
          accountId: SYSTEM_ACCOUNT_IDS.eftClearing,
          direction: "credit",
          layer: "pending_out",
          amountCents: 4000,
        }),
      ]),
    );

    expect(await countRows("simulator_transfers")).toBe(beforeSim + 1);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
  });
});

describe("AC-2.2 EFT debit origination", () => {
  it("AC-2.2 EFT debit origination raises pendingInCents and leaves availableCents unchanged", async () => {
    const before = await accountById("acct_reserve");
    const response = await postJson(eftDebitBody({ amountCents: 2500 }), "ac-2-2-eft-debit");
    expect(response.status).toBe(201);
    expect(response.json.status).toBe("pending");
    expect(response.json.railReference).toBeTruthy();

    const after = await accountById("acct_reserve");
    expect(after.pendingInCents).toBe(before.pendingInCents + 2500);
    expect(after.availableCents).toBe(before.availableCents);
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
    const pendingIn = ledgerBody.transactions.find((transaction) => transaction.kind === "hold");
    expect(pendingIn!.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: SYSTEM_ACCOUNT_IDS.eftClearing,
          direction: "debit",
          layer: "pending_in",
          amountCents: 2500,
        }),
        expect.objectContaining({
          accountId: "acct_reserve",
          direction: "credit",
          layer: "pending_in",
          amountCents: 2500,
        }),
      ]),
    );
  });
});

describe("AC-2.3 Negative EFT validation", () => {
  it("AC-2.3 rejects invalid routing with INVALID_ROUTING_NUMBER and writes nothing", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    for (const routingNumber of ["00494480", "00049448", "0004944801", "100494480", "00049448a"]) {
      const response = await postJson(
        eftCreditBody({
          counterparty: { name: "Demo Vendor", routingNumber, accountNumber: "0001007" },
        }),
        `ac-2-3-routing-${routingNumber}`,
      );
      expect(response.status).toBe(400);
      expect((response.json.error as { code: string }).code).toBe("INVALID_ROUTING_NUMBER");
    }

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });

  it("AC-2.3 rejects a missing or non-3-digit CPA code with zero writes", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    const missing = { ...eftCreditBody() };
    delete missing.cpaTransactionCode;
    const missingResponse = await postJson(missing, "ac-2-3-cpa-missing");
    expect(missingResponse.status).toBe(400);
    expect(["CPA_TRANSACTION_CODE_REQUIRED", "VALIDATION_FAILED"]).toContain(
      (missingResponse.json.error as { code: string }).code,
    );

    for (const cpaTransactionCode of ["20", "4500", "45a"]) {
      const response = await postJson(eftCreditBody({ cpaTransactionCode }), `ac-2-3-cpa-${cpaTransactionCode}`);
      expect(response.status).toBe(400);
      expect(["CPA_TRANSACTION_CODE_REQUIRED", "VALIDATION_FAILED"]).toContain(
        (response.json.error as { code: string }).code,
      );
    }

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });

  it("AC-2.3 rejects an EFT account number outside 7-12 digits with zero writes", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    for (const accountNumber of ["123456", "1234567890123"]) {
      const response = await postJson(
        eftCreditBody({
          counterparty: { name: "Demo Vendor", routingNumber: "000494480", accountNumber },
        }),
        `ac-2-3-account-${accountNumber}`,
      );
      expect(response.status).toBe(400);
      expect((response.json.error as { code: string }).code).toBe("VALIDATION_FAILED");
    }

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });
});

describe("AC-2.4 Amount, currency, funds, and account checks", () => {
  it("AC-2.4 rejects fractional, zero, negative, and non-CAD amounts with zero writes", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");

    for (const amountCents of [10.5, 0, -25]) {
      const response = await postJson(eftCreditBody({ amountCents }), `ac-2-4-amount-${String(amountCents)}`);
      expect(response.status).toBe(400);
    }
    const currency = await postJson(eftCreditBody({ currency: "USD" }), "ac-2-4-currency");
    expect(currency.status).toBe(400);

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
  });

  it("AC-2.4 returns 422 INSUFFICIENT_FUNDS and posts no hold", async () => {
    const before = await accountById("acct_operating");
    const beforeEntries = await countRows("ledger_entries");
    const response = await postJson(
      eftCreditBody({ sourceAccountId: "acct_operating", amountCents: before.availableCents + 1 }),
      "ac-2-4-insufficient",
    );
    expect(response.status).toBe(422);
    expect((response.json.error as { code: string }).code).toBe("INSUFFICIENT_FUNDS");
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    const after = await accountById("acct_operating");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.pendingOutCents).toBe(before.pendingOutCents);
  });

  it("AC-2.4 returns 404 ACCOUNT_NOT_FOUND for an unknown source account", async () => {
    const beforeTransfers = await countRows("transfers");
    const response = await postJson(
      eftCreditBody({ sourceAccountId: "acct_missing" }),
      "ac-2-4-missing-account",
    );
    expect(response.status).toBe(404);
    expect((response.json.error as { code: string }).code).toBe("ACCOUNT_NOT_FOUND");
    expect(await countRows("transfers")).toBe(beforeTransfers);
  });
});

describe("AC-2.5 Book transfer", () => {
  it("AC-2.5 book transfer completes immediately without calling the simulator", async () => {
    const sourceBefore = await accountById("acct_payroll");
    const destBefore = await accountById("acct_reserve");
    const beforeSim = await countRows("simulator_transfers");

    const response = await postJson(
      {
        rail: "book",
        amountCents: 1500,
        currency: "CAD",
        sourceAccountId: "acct_payroll",
        destinationAccountId: "acct_reserve",
      },
      "ac-2-5-book",
    );
    expect(response.status).toBe(201);
    expect(response.json.status).toBe("completed");
    expect(response.json.railReference).toBeUndefined();

    const sourceAfter = await accountById("acct_payroll");
    const destAfter = await accountById("acct_reserve");
    expect(sourceAfter.availableCents).toBe(sourceBefore.availableCents - 1500);
    expect(destAfter.availableCents).toBe(destBefore.availableCents + 1500);
    expect(sourceAfter.postedCents).toBe(sourceBefore.postedCents - 1500);
    expect(destAfter.postedCents).toBe(destBefore.postedCents + 1500);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);

    const ledger = await getLedger(
      new Request(`http://localhost/api/ledger?transferId=${String(response.json.id)}`),
    );
    const ledgerBody = (await ledger.json()) as {
      transactions: Array<{
        kind: string;
        entries: Array<{ accountId: string; direction: string; layer: string; amountCents: number }>;
      }>;
    };
    const book = ledgerBody.transactions.find((transaction) => transaction.kind === "book");
    expect(book!.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: "acct_payroll",
          direction: "debit",
          layer: "posted",
          amountCents: 1500,
        }),
        expect.objectContaining({
          accountId: "acct_reserve",
          direction: "credit",
          layer: "posted",
          amountCents: 1500,
        }),
      ]),
    );
  });

  it("AC-2.5 rejects same-account and unknown-destination book transfers with zero writes", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");

    const same = await postJson(
      {
        rail: "book",
        amountCents: 1000,
        sourceAccountId: "acct_operating",
        destinationAccountId: "acct_operating",
      },
      "ac-2-5-same-account",
    );
    expect(same.status).toBe(400);

    const unknown = await postJson(
      {
        rail: "book",
        amountCents: 1000,
        sourceAccountId: "acct_operating",
        destinationAccountId: "acct_missing",
      },
      "ac-2-5-unknown-dest",
    );
    expect(unknown.status).toBe(404);
    expect((unknown.json.error as { code: string }).code).toBe("ACCOUNT_NOT_FOUND");

    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
  });
});

describe("AC-2.6 Idempotency", () => {
  it("AC-2.6 missing Idempotency-Key returns 400 IDEMPOTENCY_KEY_REQUIRED", async () => {
    const beforeTransfers = await countRows("transfers");
    const response = await postJson(eftCreditBody({ amountCents: 1100 }), null);
    expect(response.status).toBe(400);
    expect((response.json.error as { code: string }).code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(await countRows("transfers")).toBe(beforeTransfers);
  });

  it("AC-2.6 replay with the same key and body returns the original response", async () => {
    const body = eftCreditBody({ amountCents: 1200, sourceAccountId: "acct_reserve" });
    const first = await postJson(body, "ac-2-6-replay");
    expect(first.status).toBe(201);

    const beforeTransfers = await countRows("transfers");
    const beforeEntries = await countRows("ledger_entries");
    const beforeSim = await countRows("simulator_transfers");

    const replay = await postJson(body, "ac-2-6-replay");
    expect(replay.status).toBe(first.status);
    expect(replay.json).toEqual(first.json);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await countRows("transfers")).toBe(beforeTransfers);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect(await countRows("simulator_transfers")).toBe(beforeSim);
  });

  it("AC-2.6 replay with a different body returns 409 IDEMPOTENCY_KEY_REUSED", async () => {
    const first = await postJson(eftCreditBody({ amountCents: 1300 }), "ac-2-6-reuse");
    expect(first.status).toBe(201);
    const reused = await postJson(eftCreditBody({ amountCents: 1301 }), "ac-2-6-reuse");
    expect(reused.status).toBe(409);
    expect((reused.json.error as { code: string }).code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("AC-2.6 omitted currency and explicit CAD replay as the same canonical request", async () => {
    const withCurrency = eftCreditBody({ amountCents: 1250, sourceAccountId: "acct_reserve" });
    const withoutCurrency = { ...withCurrency };
    delete withoutCurrency.currency;

    const first = await postJson(withoutCurrency, "ac-2-6-currency-default");
    expect(first.status).toBe(201);

    const replay = await postJson(withCurrency, "ac-2-6-currency-default");
    expect(replay.status).toBe(201);
    expect(replay.json).toEqual(first.json);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
  });

  it("AC-2.6 existing key with an invalid different body returns 409 IDEMPOTENCY_KEY_REUSED", async () => {
    const first = await postJson(eftCreditBody({ amountCents: 1350 }), "ac-2-6-reuse-invalid");
    expect(first.status).toBe(201);

    const reused = await postJson(
      eftCreditBody({
        amountCents: 1350,
        counterparty: { name: "Demo Vendor", routingNumber: "bad", accountNumber: "0001007" },
      }),
      "ac-2-6-reuse-invalid",
    );
    expect(reused.status).toBe(409);
    expect((reused.json.error as { code: string }).code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("AC-2.6 concurrent identical requests create exactly one transfer and one hold", async () => {
    const beforeTransfers = await countRows("transfers");
    const beforeHolds = await countRows("ledger_transactions");
    const body = eftCreditBody({ amountCents: 1400, sourceAccountId: "acct_reserve" });

    const [left, right] = await Promise.all([
      postJson(body, "ac-2-6-concurrent"),
      postJson(body, "ac-2-6-concurrent"),
    ]);

    const statuses = [left.status, right.status].sort();
    expect(statuses[0] === 201 || statuses[0] === 409).toBe(true);
    expect(left.status === 201 || right.status === 201).toBe(true);
    if (left.status === 201 && right.status === 201) {
      expect(left.json).toEqual(right.json);
      expect(
        left.headers.get("Idempotent-Replayed") === "true" || right.headers.get("Idempotent-Replayed") === "true",
      ).toBe(true);
    }

    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
    const pool = getPool();
    const holds = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_transactions WHERE kind = 'hold' AND transfer_id IN (
         SELECT id FROM transfers WHERE amount_cents = 1400 AND source_account_id = 'acct_reserve'
       )`,
    );
    expect(Number(holds.rows[0]?.count ?? 0)).toBe(1);
    expect(await countRows("ledger_transactions")).toBeGreaterThanOrEqual(beforeHolds + 1);
  });
});

describe("AC-2.7 Simulator failure", () => {
  it("AC-2.7 simulator rejection returns 502, releases the hold, and restores balances", async () => {
    process.env.SIM_REJECT_SUBMISSIONS = "true";
    const before = await accountById("acct_payroll");
    const response = await postJson(eftCreditBody({ amountCents: 1600 }), "ac-2-7-rail-fail");
    expect(response.status).toBe(502);
    expect((response.json.error as { code: string }).code).toBe("RAIL_SUBMIT_FAILED");

    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.pendingOutCents).toBe(before.pendingOutCents);
    expect(after.postedCents).toBe(before.postedCents);

    const pool = getPool();
    const failed = await pool.query<{ status: string; failure_reason: string | null }>(
      `SELECT status, failure_reason FROM transfers WHERE amount_cents = 1600 AND source_account_id = 'acct_payroll' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(failed.rows[0]?.status).toBe("failed");

    const releases = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_transactions WHERE kind = 'hold_release'`,
    );
    expect(Number(releases.rows[0]?.count ?? 0)).toBeGreaterThanOrEqual(1);
  });
});

describe("AC-2.8 Ledger invariants", () => {
  it("AC-2.8 ledger transactions stay zero-sum and derived CAD balances match GET /api/accounts", async () => {
    await assertLedgerInvariants();
    const { rails } = createServices();
    expect(rails).toBeDefined();
  });
});

describe("AC-2.4 concurrent full-balance outgoing transfers", () => {
  it("AC-2.4 concurrent full-balance EFT credits allow exactly one 201 and keep availableCents >= 0", async () => {
    const before = await accountById("acct_operating");
    expect(before.availableCents).toBeGreaterThan(0);
    const amountCents = before.availableCents;
    const beforeTransfers = await countRows("transfers");

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        postJson(
          eftCreditBody({ sourceAccountId: "acct_operating", amountCents }),
          `ac-2-4-eft-race-${index}`,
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

    const after = await accountById("acct_operating");
    expect(after.availableCents).toBe(0);
    expect(after.availableCents).toBeGreaterThanOrEqual(0);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
  });

  it("AC-2.4 concurrent full-balance Book transfers allow exactly one 201 and keep availableCents >= 0", async () => {
    const before = await accountById("acct_reserve");
    expect(before.availableCents).toBeGreaterThan(0);
    const amountCents = before.availableCents;
    const beforeTransfers = await countRows("transfers");

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        postJson(
          {
            rail: "book",
            amountCents,
            currency: "CAD",
            sourceAccountId: "acct_reserve",
            destinationAccountId: "acct_payroll",
          },
          `ac-2-4-book-race-${index}`,
        ),
      ),
    );

    const created = results.filter((result) => result.status === 201);
    const rejected = results.filter((result) => result.status === 422);
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(7);
    expect(rejected.every((result) => (result.json.error as { code: string }).code === "INSUFFICIENT_FUNDS")).toBe(
      true,
    );

    const after = await accountById("acct_reserve");
    expect(after.availableCents).toBe(0);
    expect(after.availableCents).toBeGreaterThanOrEqual(0);
    expect(await countRows("transfers")).toBe(beforeTransfers + 1);
  });
});

describe("RailGateway idempotent resubmit", () => {
  it("returns a deterministic railReference when the same transfer is submitted twice", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1700 }), "ac-2-rail-resubmit");
    expect(created.status).toBe(201);
    const { rails } = createServices();
    const again = await rails.submit(
      {
        id: String(created.json.id),
        rail: "eft",
        direction: "credit",
        amountCents: 1700,
        currency: "CAD",
      },
      "ac-2-rail-resubmit",
    );
    expect(again.railReference).toBe(created.json.railReference);
    const pool = getPool();
    const rows = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM simulator_transfers WHERE transfer_id = $1`,
      [created.json.id],
    );
    expect(Number(rows.rows[0]?.count ?? 0)).toBe(1);
  });

  it("returns the same railReference when the same idempotencyKey is resubmitted", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1800 }), "ac-2-rail-key-resubmit");
    expect(created.status).toBe(201);
    const { rails } = createServices();
    const again = await rails.submit(
      {
        id: "tr_different_transfer_id",
        rail: "eft",
        direction: "credit",
        amountCents: 1800,
        currency: "CAD",
      },
      "ac-2-rail-key-resubmit",
    );
    expect(again.railReference).toBe(created.json.railReference);
    const pool = getPool();
    const rows = await pool.query<{ count: string; idempotency_key: string }>(
      `SELECT count(*)::text AS count, min(idempotency_key) AS idempotency_key
       FROM simulator_transfers
       WHERE idempotency_key = $1`,
      ["ac-2-rail-key-resubmit"],
    );
    expect(Number(rows.rows[0]?.count ?? 0)).toBe(1);
    expect(rows.rows[0]?.idempotency_key).toBe("ac-2-rail-key-resubmit");
  });
});
