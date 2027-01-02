import { describe, expect, it } from "vitest";
import { InvalidSignatureError } from "@/domain/errors";
import { decideWebhookTransition } from "@/domain/transfer-state";
import { parseSimulatorTrigger, parseWebhookPayload } from "@/domain/webhook";
import { signRailWebhook } from "@/infra/rail-simulator/signer";
import { verifyRailSignature } from "@/infra/rail-simulator/signature";
import { WebhookService } from "@/services/webhook-service";

describe("AC-4.1 webhook signatures", () => {
  const secret = "unit-secret";
  const body = JSON.stringify({ event: "completed", data: { transferId: "tr_1" } });

  it("AC-4.1 accepts a valid hex HMAC-SHA-256 signature", () => {
    const signature = signRailWebhook(body, secret);
    expect(verifyRailSignature(body, signature, secret)).toBe(true);
  });

  it("AC-4.1 rejects missing, malformed, wrong-secret, and altered-body signatures", () => {
    const signature = signRailWebhook(body, secret);
    expect(verifyRailSignature(body, null, secret)).toBe(false);
    expect(verifyRailSignature(body, "not-hex", secret)).toBe(false);
    expect(verifyRailSignature(body, signature, "other-secret")).toBe(false);
    expect(verifyRailSignature(`${body} `, signature, secret)).toBe(false);
  });

  it("AC-4.1 webhook service writes nothing when the signature is invalid", async () => {
    const service = new WebhookService({
      processIncoming: async () => {
        throw new Error("must not process");
      },
      reconcileUnmatched: async () => undefined,
      getByEventId: async () => null,
    });
    await expect(
      service.handle({ rawBody: body, eventId: "evt_1", signatureValid: false }),
    ).rejects.toBeInstanceOf(InvalidSignatureError);
  });
});

describe("AC-4.6 webhook transition matrix", () => {
  it("AC-4.2 pending EFT completed settles and pending Interac deposited settles", () => {
    expect(
      decideWebhookTransition({ rail: "eft", direction: "credit", status: "pending", event: "completed" }),
    ).toMatchObject({ action: "apply", nextStatus: "completed", ledger: "settle_outgoing" });
    expect(
      decideWebhookTransition({ rail: "eft", direction: "debit", status: "pending", event: "completed" }),
    ).toMatchObject({ action: "apply", nextStatus: "completed", ledger: "settle_incoming" });
    expect(
      decideWebhookTransition({ rail: "interac", direction: "credit", status: "pending", event: "deposited" }),
    ).toMatchObject({ action: "apply", nextStatus: "completed", ledger: "settle_outgoing" });
  });

  it("AC-4.3 pending EFT returned releases and completed EFT returned reverses", () => {
    expect(
      decideWebhookTransition({ rail: "eft", direction: "credit", status: "pending", event: "returned" }),
    ).toMatchObject({ action: "apply", nextStatus: "returned", ledger: "release_outgoing" });
    expect(
      decideWebhookTransition({ rail: "eft", direction: "debit", status: "completed", event: "returned" }),
    ).toMatchObject({ action: "apply", nextStatus: "returned", ledger: "reverse_incoming" });
  });

  it("AC-4.6 terminal states ignore late completed events and book ignores rail webhooks", () => {
    expect(
      decideWebhookTransition({ rail: "eft", direction: "credit", status: "returned", event: "completed" }),
    ).toEqual({ action: "ignore" });
    expect(
      decideWebhookTransition({ rail: "interac", direction: "credit", status: "cancelled", event: "deposited" }),
    ).toEqual({ action: "ignore" });
    expect(
      decideWebhookTransition({ rail: "eft", direction: "credit", status: "completed", event: "completed" }),
    ).toEqual({ action: "ignore" });
    expect(
      decideWebhookTransition({ rail: "book", direction: "credit", status: "completed", event: "completed" }),
    ).toEqual({ action: "ignore" });
  });
});

describe("AC-4.3 and AC-4.8 payload validation", () => {
  it("AC-4.3 returned webhook requires a CPA return code", () => {
    expect(() => parseWebhookPayload({ event: "returned", data: { transferId: "tr_1" } })).toThrow(
      /returnCode/,
    );
  });

  it("AC-4.8 simulator trigger rejects returned without returnCode", () => {
    expect(() => parseSimulatorTrigger({ transferId: "tr_1", outcome: "returned" })).toThrow(/returnCode/);
  });
});
