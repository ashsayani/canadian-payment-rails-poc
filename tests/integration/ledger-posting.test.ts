import { describe, expect, it } from "vitest";
import { UnbalancedLedgerError } from "@/domain/errors";
import { SYSTEM_ACCOUNT_IDS, buildOpeningTransaction } from "@/domain/ledger";
import { createServices } from "@/infra/container";

describe("AC-1.3 balanced append-only ledger posting", () => {
  it("AC-1.3 writes a balanced opening transaction atomically", async () => {
    const { ledgerService, ledger } = createServices();
    const beforeTx = await ledger.countTransactions();
    const beforeEntries = await ledger.countEntries();

    const posted = await ledgerService.post(
      buildOpeningTransaction({
        customerAccountId: "acct_reserve",
        amountCents: 1234,
        description: "AC-1.3 atomic opening",
      }),
    );

    expect(posted.entries).toHaveLength(2);
    expect(await ledger.countTransactions()).toBe(beforeTx + 1);
    expect(await ledger.countEntries()).toBe(beforeEntries + 2);
    expect(posted.entries.map((entry) => entry.accountId).sort()).toEqual(
      ["acct_reserve", SYSTEM_ACCOUNT_IDS.openingEquity].sort(),
    );
  });

  it("AC-1.3 rejects an unbalanced transaction and writes nothing", async () => {
    const { ledgerService, ledger } = createServices();
    const beforeTx = await ledger.countTransactions();
    const beforeEntries = await ledger.countEntries();

    await expect(
      ledgerService.post({
        transferId: null,
        kind: "opening",
        description: "unbalanced write",
        entries: [
          {
            accountId: SYSTEM_ACCOUNT_IDS.openingEquity,
            direction: "debit",
            layer: "posted",
            amountCents: 500,
            currency: "CAD",
          },
          {
            accountId: "acct_operating",
            direction: "credit",
            layer: "posted",
            amountCents: 400,
            currency: "CAD",
          },
        ],
      }),
    ).rejects.toThrow(UnbalancedLedgerError);

    expect(await ledger.countTransactions()).toBe(beforeTx);
    expect(await ledger.countEntries()).toBe(beforeEntries);
  });

  it("AC-1.3 rejects a direct repository post of unbalanced entries and writes nothing", async () => {
    const { ledger } = createServices();
    const beforeTx = await ledger.countTransactions();
    const beforeEntries = await ledger.countEntries();

    await expect(
      ledger.postTransaction({
        transferId: null,
        kind: "opening",
        description: "direct unbalanced repository write",
        entries: [
          {
            accountId: SYSTEM_ACCOUNT_IDS.openingEquity,
            direction: "debit",
            layer: "posted",
            amountCents: 700,
            currency: "CAD",
          },
          {
            accountId: "acct_operating",
            direction: "credit",
            layer: "posted",
            amountCents: 650,
            currency: "CAD",
          },
        ],
      }),
    ).rejects.toThrow(UnbalancedLedgerError);

    expect(await ledger.countTransactions()).toBe(beforeTx);
    expect(await ledger.countEntries()).toBe(beforeEntries);
  });
});
