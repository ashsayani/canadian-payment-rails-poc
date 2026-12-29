import { describe, expect, it } from "vitest";
import {
  CpaTransactionCodeRequiredError,
  InteracContactRequiredError,
  InteracDebitNotAllowedError,
  InvalidRoutingNumberError,
  ValidationFailedError,
} from "@/domain/errors";
import {
  buildBookTransfer,
  buildPendingInRelease,
  buildPendingOutHoldRelease,
  SYSTEM_ACCOUNT_IDS,
} from "@/domain/ledger";
import { assertDistinctBookAccounts } from "@/domain/rails/book";
import {
  assertCaCpaRouting,
  assertCpaTransactionCode,
  assertEftAccountNumber,
} from "@/domain/rails/eft";
import {
  assertInteracContact,
  assertInteracCredit,
  assertInteracRejectsBankNumbers,
  resolveInteracDeliveryMode,
} from "@/domain/rails/interac";
import { parseCreateTransferRequest } from "@/domain/transfer-request";

const validEft = {
  rail: "eft",
  direction: "credit",
  amountCents: 4000,
  currency: "CAD",
  sourceAccountId: "acct_operating",
  cpaTransactionCode: "450",
  counterparty: {
    name: "Demo Vendor",
    routingNumber: "000494480",
    accountNumber: "0001007",
  },
};

describe("AC-2.3 EFT validators", () => {
  it("AC-2.3 accepts ca_cpa routing, 7-12 digit accounts, and 3-digit CPA codes", () => {
    expect(assertCaCpaRouting("000494480")).toBe("000494480");
    expect(assertEftAccountNumber("0001007")).toBe("0001007");
    expect(assertEftAccountNumber("123456789012")).toBe("123456789012");
    expect(assertCpaTransactionCode("200")).toBe("200");
    expect(assertCpaTransactionCode("450")).toBe("450");
  });

  it("AC-2.3 rejects routing that fails ^0\\d{8}$", () => {
    for (const routing of ["00494480", "00049448", "0004944801", "100494480", "00049448a", ""]) {
      expect(() => assertCaCpaRouting(routing)).toThrow(InvalidRoutingNumberError);
    }
  });

  it("AC-2.3 requires a 3-digit CPA transaction code", () => {
    expect(() => assertCpaTransactionCode(undefined)).toThrow(CpaTransactionCodeRequiredError);
    expect(() => assertCpaTransactionCode("")).toThrow(CpaTransactionCodeRequiredError);
    expect(() => assertCpaTransactionCode("20")).toThrow(CpaTransactionCodeRequiredError);
    expect(() => assertCpaTransactionCode("4500")).toThrow(CpaTransactionCodeRequiredError);
    expect(() => assertCpaTransactionCode("45a")).toThrow(CpaTransactionCodeRequiredError);
  });

  it("AC-2.3 rejects EFT account numbers outside 7-12 digits", () => {
    expect(() => assertEftAccountNumber("123456")).toThrow(ValidationFailedError);
    expect(() => assertEftAccountNumber("1234567890123")).toThrow(ValidationFailedError);
    expect(() => assertEftAccountNumber("12345ab")).toThrow(ValidationFailedError);
  });
});

describe("AC-2.3 and AC-2.5 Zod transfer union", () => {
  it("AC-2.3 maps invalid EFT routing to INVALID_ROUTING_NUMBER", () => {
    expect(() =>
      parseCreateTransferRequest({
        ...validEft,
        counterparty: { ...validEft.counterparty, routingNumber: "00494480" },
      }),
    ).toThrow(InvalidRoutingNumberError);
  });

  it("AC-2.3 maps a missing CPA transaction code to CPA_TRANSACTION_CODE_REQUIRED", () => {
    const withoutCode = {
      rail: validEft.rail,
      direction: validEft.direction,
      amountCents: validEft.amountCents,
      currency: validEft.currency,
      sourceAccountId: validEft.sourceAccountId,
      counterparty: validEft.counterparty,
    };
    expect(() => parseCreateTransferRequest(withoutCode)).toThrow(CpaTransactionCodeRequiredError);
  });

  it("AC-2.4 rejects fractional, zero, negative, and non-CAD amounts", () => {
    expect(() => parseCreateTransferRequest({ ...validEft, amountCents: 10.5 })).toThrow(ValidationFailedError);
    expect(() => parseCreateTransferRequest({ ...validEft, amountCents: 0 })).toThrow(ValidationFailedError);
    expect(() => parseCreateTransferRequest({ ...validEft, amountCents: -1 })).toThrow(ValidationFailedError);
    expect(() => parseCreateTransferRequest({ ...validEft, currency: "USD" })).toThrow(ValidationFailedError);
  });

  it("AC-2.5 rejects a book transfer to the same account", () => {
    expect(() => assertDistinctBookAccounts("acct_operating", "acct_operating")).toThrow(ValidationFailedError);
    expect(() =>
      parseCreateTransferRequest({
        rail: "book",
        amountCents: 1000,
        sourceAccountId: "acct_operating",
        destinationAccountId: "acct_operating",
      }),
    ).toThrow(ValidationFailedError);
  });

  it("AC-3.1 accepts a valid Interac credit and defaults deliveryMode to security_question", () => {
    const parsed = parseCreateTransferRequest({
      rail: "interac",
      direction: "credit",
      amountCents: 1000,
      sourceAccountId: "acct_operating",
      counterparty: { name: "Demo", email: "demo@example.com" },
    });
    expect(parsed.rail).toBe("interac");
    if (parsed.rail === "interac") {
      expect(parsed.deliveryMode).toBe("security_question");
      expect(parsed.counterparty.email).toBe("demo@example.com");
    }
  });

  it("AC-3.1 accepts a valid mobile when email is blank", () => {
    const parsed = parseCreateTransferRequest({
      rail: "interac",
      direction: "credit",
      amountCents: 1000,
      sourceAccountId: "acct_operating",
      counterparty: { name: "Demo", email: "", mobile: "4165550100" },
    });
    expect(parsed.rail).toBe("interac");
    if (parsed.rail === "interac") {
      expect(parsed.counterparty.mobile).toBe("4165550100");
      expect(parsed.counterparty.email).toBeUndefined();
    }
  });
});

describe("AC-3.1 and AC-3.3 Interac validators", () => {
  it("AC-3.1 accepts email and 10-digit mobile with or without +1", () => {
    expect(assertInteracContact({ email: "payee@example.com" }).email).toBe("payee@example.com");
    expect(assertInteracContact({ mobile: "4165550100" }).mobile).toBe("4165550100");
    expect(assertInteracContact({ mobile: "+14165550100" }).mobile).toBe("+14165550100");
  });

  it("AC-3.2 defaults missing deliveryMode to security_question and accepts autodeposit", () => {
    expect(resolveInteracDeliveryMode(undefined)).toBe("security_question");
    expect(resolveInteracDeliveryMode("autodeposit")).toBe("autodeposit");
    expect(() => resolveInteracDeliveryMode("sms")).toThrow(ValidationFailedError);
  });

  it("AC-3.3 maps Interac debit to INTERAC_DEBIT_NOT_ALLOWED", () => {
    expect(() => assertInteracCredit("debit")).toThrow(InteracDebitNotAllowedError);
    expect(() =>
      parseCreateTransferRequest({
        rail: "interac",
        direction: "debit",
        amountCents: 1000,
        sourceAccountId: "acct_operating",
        counterparty: { name: "Demo", email: "demo@example.com" },
      }),
    ).toThrow(InteracDebitNotAllowedError);
  });

  it("AC-3.3 maps missing or invalid Interac contact to INTERAC_CONTACT_REQUIRED", () => {
    expect(() => assertInteracContact({})).toThrow(InteracContactRequiredError);
    expect(() => assertInteracContact({ email: "not-an-email" })).toThrow(InteracContactRequiredError);
    expect(() => assertInteracContact({ mobile: "416555010" })).toThrow(InteracContactRequiredError);
    expect(() =>
      parseCreateTransferRequest({
        rail: "interac",
        direction: "credit",
        amountCents: 1000,
        sourceAccountId: "acct_operating",
        counterparty: { name: "Demo" },
      }),
    ).toThrow(InteracContactRequiredError);
  });

  it("AC-3.3 rejects Interac routing or account numbers with VALIDATION_FAILED", () => {
    expect(() =>
      assertInteracRejectsBankNumbers({ name: "Demo", email: "demo@example.com", routingNumber: "000494480" }),
    ).toThrow(ValidationFailedError);
    expect(() =>
      parseCreateTransferRequest({
        rail: "interac",
        direction: "credit",
        amountCents: 1000,
        sourceAccountId: "acct_operating",
        counterparty: {
          name: "Demo",
          email: "demo@example.com",
          accountNumber: "0001007",
        },
      }),
    ).toThrow(ValidationFailedError);
  });
});

describe("AC-2.5 and AC-2.7 ledger builders", () => {
  it("AC-2.5 builds a balanced posted book transfer", () => {
    const draft = buildBookTransfer({
      sourceAccountId: "acct_operating",
      destinationAccountId: "acct_payroll",
      amountCents: 1500,
    });
    expect(draft.kind).toBe("book");
    expect(draft.entries).toEqual([
      expect.objectContaining({
        accountId: "acct_operating",
        direction: "debit",
        layer: "posted",
        amountCents: 1500,
      }),
      expect.objectContaining({
        accountId: "acct_payroll",
        direction: "credit",
        layer: "posted",
        amountCents: 1500,
      }),
    ]);
  });

  it("AC-2.7 builds balanced hold-release entries for pending_out and pending_in", () => {
    const creditRelease = buildPendingOutHoldRelease({
      customerAccountId: "acct_operating",
      clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
      amountCents: 4000,
    });
    expect(creditRelease.kind).toBe("hold_release");
    expect(creditRelease.entries[0]).toMatchObject({
      accountId: "acct_operating",
      direction: "credit",
      layer: "pending_out",
    });

    const debitRelease = buildPendingInRelease({
      customerAccountId: "acct_operating",
      clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
      amountCents: 2500,
    });
    expect(debitRelease.entries[0]).toMatchObject({
      accountId: SYSTEM_ACCOUNT_IDS.eftClearing,
      direction: "credit",
      layer: "pending_in",
    });
  });
});
