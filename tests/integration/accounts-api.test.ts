import { describe, expect, it } from "vitest";
import { GET as getAccounts } from "@/app/api/accounts/route";
import { GET as getLedger } from "@/app/api/ledger/route";
import { SYSTEM_ACCOUNT_IDS, buildPendingOutHold } from "@/domain/ledger";
import { createServices } from "@/infra/container";

describe("AC-1.4 derived balances via GET /api/accounts", () => {
  it("AC-1.4 returns derived posted, pending, and available CAD cents", async () => {
    const { ledgerService } = createServices();
    await ledgerService.post(
      buildPendingOutHold({
        customerAccountId: "acct_operating",
        clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
        amountCents: 4000,
        description: "AC-1.4 pending_out hold",
      }),
    );

    const response = await getAccounts();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      accounts: Array<{
        id: string;
        postedCents: number;
        pendingOutCents: number;
        pendingInCents: number;
        availableCents: number;
        currency: string;
      }>;
    };

    const operating = body.accounts.find((account) => account.id === "acct_operating");
    expect(operating).toBeDefined();
    expect(operating?.currency).toBe("CAD");
    expect(operating?.postedCents).toBe(10_000);
    expect(operating?.pendingOutCents).toBe(4000);
    expect(operating?.pendingInCents).toBe(0);
    expect(operating?.availableCents).toBe(operating!.postedCents - operating!.pendingOutCents);
    expect(operating?.availableCents).toBe(6000);

    const payroll = body.accounts.find((account) => account.id === "acct_payroll");
    expect(payroll?.postedCents).toBe(250_000);
    expect(payroll?.availableCents).toBe(250_000);
  });
});

describe("GET /api/ledger", () => {
  it("AC-1.3 lists opening ledger transactions with balanced CAD entries", async () => {
    const response = await getLedger(new Request("http://localhost/api/ledger?accountId=acct_payroll"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      transactions: Array<{
        kind: string;
        entries: Array<{ accountId: string; direction: string; layer: string; amountCents: number }>;
      }>;
    };

    const opening = body.transactions.find((transaction) => transaction.kind === "opening");
    expect(opening).toBeDefined();
    const debits = opening!.entries
      .filter((entry) => entry.direction === "debit")
      .reduce((sum, entry) => sum + entry.amountCents, 0);
    const credits = opening!.entries
      .filter((entry) => entry.direction === "credit")
      .reduce((sum, entry) => sum + entry.amountCents, 0);
    expect(debits).toBe(credits);
    expect(opening!.entries.every((entry) => entry.layer === "posted")).toBe(true);
  });
});
