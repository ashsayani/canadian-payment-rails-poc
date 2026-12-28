import { describe, expect, it } from "vitest";
import { InvalidAmountError, UnbalancedLedgerError } from "@/domain/errors";
import {
  SYSTEM_ACCOUNT_IDS,
  assertBalancedByLayer,
  buildEntry,
  buildLedgerTransaction,
  buildOpeningTransaction,
  buildPendingIn,
  buildPendingOutHold,
  deriveAccountBalances,
} from "@/domain/ledger";

describe("AC-1.2 ledger entry money guard", () => {
  it("AC-1.2 rejects a ledger entry with a fractional amount", () => {
    expect(() =>
      buildEntry({
        accountId: "acct_operating",
        direction: "credit",
        layer: "posted",
        amountCents: 10.25,
      }),
    ).toThrow(InvalidAmountError);
  });

  it("AC-1.2 rejects a ledger entry with a zero or negative amount", () => {
    expect(() =>
      buildEntry({
        accountId: "acct_operating",
        direction: "credit",
        layer: "posted",
        amountCents: 0,
      }),
    ).toThrow(InvalidAmountError);
    expect(() =>
      buildEntry({
        accountId: "acct_operating",
        direction: "debit",
        layer: "posted",
        amountCents: -50,
      }),
    ).toThrow(InvalidAmountError);
  });
});

describe("AC-1.3 balanced ledger builder", () => {
  it("AC-1.3 accepts a balanced opening transaction", () => {
    const draft = buildOpeningTransaction({
      customerAccountId: "acct_operating",
      amountCents: 10_000,
    });
    expect(draft.kind).toBe("opening");
    expect(draft.entries).toHaveLength(2);
    expect(draft.entries[0]).toMatchObject({
      accountId: SYSTEM_ACCOUNT_IDS.openingEquity,
      direction: "debit",
      layer: "posted",
      amountCents: 10_000,
      currency: "CAD",
    });
    expect(draft.entries[1]).toMatchObject({
      accountId: "acct_operating",
      direction: "credit",
      layer: "posted",
      amountCents: 10_000,
    });
  });

  it("AC-1.3 rejects a transaction whose posted debits and credits do not match", () => {
    expect(() =>
      buildLedgerTransaction({
        kind: "opening",
        description: "unbalanced posted",
        entries: [
          {
            accountId: SYSTEM_ACCOUNT_IDS.openingEquity,
            direction: "debit",
            layer: "posted",
            amountCents: 1000,
          },
          {
            accountId: "acct_operating",
            direction: "credit",
            layer: "posted",
            amountCents: 900,
          },
        ],
      }),
    ).toThrow(UnbalancedLedgerError);
  });

  it("AC-1.3 rejects a transaction whose pending_out layer is unbalanced", () => {
    expect(() =>
      assertBalancedByLayer([
        {
          accountId: "acct_operating",
          direction: "debit",
          layer: "pending_out",
          amountCents: 4000,
          currency: "CAD",
        },
        {
          accountId: SYSTEM_ACCOUNT_IDS.eftClearing,
          direction: "credit",
          layer: "pending_out",
          amountCents: 3999,
          currency: "CAD",
        },
      ]),
    ).toThrow(UnbalancedLedgerError);
  });

  it("AC-1.3 rejects a transaction whose pending_in layer is unbalanced", () => {
    expect(() =>
      assertBalancedByLayer([
        {
          accountId: SYSTEM_ACCOUNT_IDS.eftClearing,
          direction: "debit",
          layer: "pending_in",
          amountCents: 2500,
          currency: "CAD",
        },
      ]),
    ).toThrow(UnbalancedLedgerError);
  });

  it("AC-1.3 requires each layer to balance independently", () => {
    expect(() =>
      buildLedgerTransaction({
        kind: "settlement",
        description: "cross-layer mismatch",
        entries: [
          {
            accountId: "acct_operating",
            direction: "debit",
            layer: "posted",
            amountCents: 4000,
          },
          {
            accountId: SYSTEM_ACCOUNT_IDS.eftClearing,
            direction: "credit",
            layer: "pending_out",
            amountCents: 4000,
          },
        ],
      }),
    ).toThrow(UnbalancedLedgerError);
  });
});

describe("AC-1.4 derived balances", () => {
  it("AC-1.4 derives posted, pending, and available CAD cents from entries", () => {
    const opening = buildOpeningTransaction({
      customerAccountId: "acct_operating",
      amountCents: 10_000,
    });
    const hold = buildPendingOutHold({
      customerAccountId: "acct_operating",
      clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
      amountCents: 4000,
    });
    const pendingIn = buildPendingIn({
      customerAccountId: "acct_operating",
      clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
      amountCents: 2500,
    });

    const customerEntries = [...opening.entries, ...hold.entries, ...pendingIn.entries].filter(
      (entry) => entry.accountId === "acct_operating",
    );
    const balances = deriveAccountBalances(customerEntries);

    expect(balances).toEqual({
      postedCents: 10_000,
      pendingOutCents: 4000,
      pendingInCents: 2500,
      availableCents: 6000,
    });
    expect(balances.pendingInCents).toBeGreaterThan(0);
    expect(balances.availableCents).toBe(balances.postedCents - balances.pendingOutCents);
    expect(balances.availableCents).not.toBe(
      balances.postedCents - balances.pendingOutCents + balances.pendingInCents,
    );
  });
});
