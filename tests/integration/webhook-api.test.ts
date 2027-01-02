import { afterEach, describe, expect, it } from "vitest";
import { createServices } from "@/infra/container";
import { getPool } from "@/infra/db/client";
import { DrizzleTransferRepository } from "@/infra/db/repositories";
import { signRailWebhook } from "@/infra/rail-simulator/signer";
import {
  accountById,
  assertLedgerInvariants,
  cancelTransfer,
  countLedgerKinds,
  countRows,
  cronDeliverEvents,
  deliverDue,
  eftCreditBody,
  eftDebitBody,
  interacCreditBody,
  listSimulatorEvents,
  postJson,
  postSignedWebhook,
  postWebhookRaw,
  transferStatus,
  triggerSimulator,
} from "./helpers";

afterEach(async () => {
  process.env.DEMO_CONTROLS_ENABLED = "true";
  await assertLedgerInvariants();
});

async function webhookCount(): Promise<number> {
  return countRows("webhook_events");
}

describe("AC-4.1 signature verification", () => {
  it("AC-4.1 valid X-Signature is processed and returns 200", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1100 }), "ac-4-1-valid");
    expect(created.status).toBe(201);
    const payload = {
      event: "completed",
      data: {
        railReference: created.json.railReference,
        transferId: created.json.id,
        rail: "eft",
        direction: "credit",
        amountCents: 1100,
        currency: "CAD",
      },
    };
    const response = await postSignedWebhook(payload, "evt-ac-4-1-valid");
    expect(response.status).toBe(200);
    expect((await transferStatus(String(created.json.id))).status).toBe("completed");
  });

  it("AC-4.1 missing, malformed, wrong-secret, or altered body returns 401 INVALID_SIGNATURE and writes nothing", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1110 }), "ac-4-1-invalid");
    const payload = JSON.stringify({
      event: "completed",
      data: { railReference: created.json.railReference, transferId: created.json.id },
    });
    const valid = signRailWebhook(payload, process.env.RAIL_WEBHOOK_SECRET ?? "");
    const beforeEvents = await webhookCount();
    const beforeEntries = await countRows("ledger_entries");
    const beforeStatus = (await transferStatus(String(created.json.id))).status;

    const missing = await postWebhookRaw({ body: payload, eventId: "evt-ac-4-1-missing" });
    const malformed = await postWebhookRaw({
      body: payload,
      eventId: "evt-ac-4-1-malformed",
      signature: "zz",
    });
    const wrong = await postWebhookRaw({
      body: payload,
      eventId: "evt-ac-4-1-wrong",
      signature: signRailWebhook(payload, "wrong-secret"),
    });
    const altered = await postWebhookRaw({
      body: `${payload} `,
      eventId: "evt-ac-4-1-altered",
      signature: valid,
    });

    for (const response of [missing, malformed, wrong, altered]) {
      expect(response.status).toBe(401);
      expect((response.json.error as { code: string }).code).toBe("INVALID_SIGNATURE");
    }
    expect(await webhookCount()).toBe(beforeEvents);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect((await transferStatus(String(created.json.id))).status).toBe(beforeStatus);
  });
});

describe("AC-4.2 EFT settlement", () => {
  it("AC-4.2 pending EFT credit plus completed releases the hold and posts settlement", async () => {
    const before = await accountById("acct_payroll");
    const created = await postJson(eftCreditBody({ amountCents: 1400 }), "ac-4-2-eft-credit");
    const triggered = await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    expect(triggered.status).toBe(200);
    const after = await accountById("acct_payroll");
    expect((await transferStatus(String(created.json.id))).status).toBe("completed");
    expect(after.postedCents).toBe(before.postedCents - 1400);
    expect(after.availableCents).toBe(before.availableCents - 1400);
    expect(after.pendingOutCents).toBe(before.pendingOutCents);
    expect(await countLedgerKinds(String(created.json.id), "hold_release")).toBe(1);
    expect(await countLedgerKinds(String(created.json.id), "settlement")).toBe(1);
  });

  it("AC-4.2 pending EFT debit plus completed releases pending_in and increases availableCents", async () => {
    const before = await accountById("acct_reserve");
    const created = await postJson(eftDebitBody({ amountCents: 1500 }), "ac-4-2-eft-debit");
    await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    const after = await accountById("acct_reserve");
    expect((await transferStatus(String(created.json.id))).status).toBe("completed");
    expect(after.pendingInCents).toBe(before.pendingInCents);
    expect(after.postedCents).toBe(before.postedCents + 1500);
    expect(after.availableCents).toBe(before.availableCents + 1500);
  });
});

describe("AC-4.3 CPA returns", () => {
  it("AC-4.3 pending EFT returned 901 902 903 releases the hold and stores return_code", async () => {
    for (const returnCode of ["901", "902", "903"] as const) {
      const before = await accountById("acct_payroll");
      const created = await postJson(eftCreditBody({ amountCents: 1200 }), `ac-4-3-pending-${returnCode}`);
      const triggered = await triggerSimulator({
        transferId: created.json.id,
        outcome: "returned",
        returnCode,
      });
      expect(triggered.status).toBe(200);
      const stored = await transferStatus(String(created.json.id));
      expect(stored.status).toBe("returned");
      expect(stored.return_code).toBe(returnCode);
      const after = await accountById("acct_payroll");
      expect(after.availableCents).toBe(before.availableCents);
      expect(after.pendingOutCents).toBe(before.pendingOutCents);
    }
  });

  it("AC-4.3 completed EFT credit returned 902 posts a posted-layer reversal", async () => {
    const before = await accountById("acct_payroll");
    const created = await postJson(eftCreditBody({ amountCents: 1300 }), "ac-4-3-credit-return");
    await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    await triggerSimulator({ transferId: created.json.id, outcome: "returned", returnCode: "902" });
    const stored = await transferStatus(String(created.json.id));
    expect(stored.status).toBe("returned");
    expect(stored.return_code).toBe("902");
    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.postedCents).toBe(before.postedCents);
    expect(await countLedgerKinds(String(created.json.id), "reversal")).toBe(1);
  });

  it("AC-4.3 completed EFT debit returned 901 NSF restores the balance", async () => {
    const before = await accountById("acct_reserve");
    const created = await postJson(eftDebitBody({ amountCents: 1600 }), "ac-4-3-debit-nsf");
    await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    await triggerSimulator({ transferId: created.json.id, outcome: "returned", returnCode: "901" });
    const after = await accountById("acct_reserve");
    expect((await transferStatus(String(created.json.id))).status).toBe("returned");
    expect(after.availableCents).toBe(before.availableCents);
    expect(after.postedCents).toBe(before.postedCents);
  });

  it("AC-4.3 returned without returnCode via POST /api/simulator/events is rejected", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1050 }), "ac-4-3-missing-code");
    const triggered = await triggerSimulator({ transferId: created.json.id, outcome: "returned" });
    expect(triggered.status).toBe(400);
    expect((await transferStatus(String(created.json.id))).status).toBe("pending");
  });
});

describe("AC-4.4 Interac outcomes", () => {
  it("AC-4.4 pending Interac deposited completes and posts settlement", async () => {
    const before = await accountById("acct_payroll");
    const created = await postJson(interacCreditBody({ amountCents: 1250 }), "ac-4-4-deposited");
    await triggerSimulator({ transferId: created.json.id, outcome: "deposited" });
    const after = await accountById("acct_payroll");
    expect((await transferStatus(String(created.json.id))).status).toBe("completed");
    expect(after.availableCents).toBe(before.availableCents - 1250);
    expect(after.postedCents).toBe(before.postedCents - 1250);
  });

  it("AC-4.4 pending Interac declined expired or cancelled releases the hold", async () => {
    for (const outcome of ["declined", "expired"] as const) {
      const before = await accountById("acct_reserve");
      const created = await postJson(
        interacCreditBody({ sourceAccountId: "acct_reserve", amountCents: 1150 }),
        `ac-4-4-${outcome}`,
      );
      await triggerSimulator({ transferId: created.json.id, outcome });
      expect((await transferStatus(String(created.json.id))).status).toBe(outcome);
      const after = await accountById("acct_reserve");
      expect(after.availableCents).toBe(before.availableCents);
    }

    const created = await postJson(interacCreditBody({ amountCents: 1160 }), "ac-4-4-cancelled-webhook");
    const payload = {
      event: "cancelled",
      data: { railReference: created.json.railReference, transferId: created.json.id },
    };
    const response = await postSignedWebhook(payload, "evt-ac-4-4-cancelled");
    expect(response.status).toBe(200);
    expect((await transferStatus(String(created.json.id))).status).toBe("cancelled");
  });
});

describe("AC-4.5 duplicate X-Event-ID", () => {
  it("AC-4.5 redelivery with the same X-Event-ID returns 200 and posts no new ledger entries", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1180 }), "ac-4-5-dup");
    await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    const beforeEntries = await countRows("ledger_entries");
    const duplicate = await triggerSimulator({
      transferId: created.json.id,
      outcome: "completed",
      duplicate: true,
    });
    expect(duplicate.status).toBe(200);
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
    expect((await transferStatus(String(created.json.id))).status).toBe("completed");
    const listed = await listSimulatorEvents();
    const events = listed.json.events as Array<{ eventId: string; deliveries: unknown[] }>;
    const match = events.find((event) => event.eventId === duplicate.json.eventId);
    expect((match?.deliveries.length ?? 0) >= 2).toBe(true);
  });
});

describe("AC-4.6 out of order and terminal states", () => {
  it("AC-4.6 returned before completed leaves returned and ignores the late completed", async () => {
    const before = await accountById("acct_payroll");
    const created = await postJson(eftCreditBody({ amountCents: 1190 }), "ac-4-6-ooo");
    await triggerSimulator({ transferId: created.json.id, outcome: "returned", returnCode: "903" });
    const late = await postSignedWebhook(
      {
        event: "completed",
        data: { railReference: created.json.railReference, transferId: created.json.id },
      },
      "evt-ac-4-6-late-completed",
    );
    expect(late.status).toBe(200);
    expect(late.json.outcome).toBe("ignored");
    expect((await transferStatus(String(created.json.id))).status).toBe("returned");
    const after = await accountById("acct_payroll");
    expect(after.availableCents).toBe(before.availableCents);
  });

  it("AC-4.6 completed transfer plus another completed with a new event ID is a no-op", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1170 }), "ac-4-6-second-complete");
    await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    const beforeEntries = await countRows("ledger_entries");
    const second = await postSignedWebhook(
      {
        event: "completed",
        data: { railReference: created.json.railReference, transferId: created.json.id },
      },
      "evt-ac-4-6-second-completed",
    );
    expect(second.status).toBe(200);
    expect(second.json.outcome).toBe("ignored");
    expect(await countRows("ledger_entries")).toBe(beforeEntries);
  });
});

describe("AC-4.7 unmatched reconciliation", () => {
  it("AC-4.7 webhook before rail_reference is saved is unmatched then applied once", async () => {
    const originalUpdate = DrizzleTransferRepository.prototype.update;
    DrizzleTransferRepository.prototype.update = async () => {
      throw new Error("simulated rail reference persist failure");
    };
    const body = eftCreditBody({ amountCents: 1210, sourceAccountId: "acct_reserve" });
    let first;
    try {
      first = await postJson(body, "ac-4-7-unmatched");
    } finally {
      DrizzleTransferRepository.prototype.update = originalUpdate;
    }
    expect(first.status).toBe(500);

    const pool = getPool();
    const pending = await pool.query<{ id: string; rail_reference: string | null }>(
      `SELECT id, rail_reference FROM transfers WHERE amount_cents = 1210 AND source_account_id = 'acct_reserve' ORDER BY created_at DESC LIMIT 1`,
    );
    const transferId = pending.rows[0]!.id;
    expect(pending.rows[0]?.rail_reference).toBeNull();

    const { rails } = createServices();
    const submitted = await rails.submit(
      {
        id: transferId,
        rail: "eft",
        direction: "credit",
        amountCents: 1210,
        currency: "CAD",
      },
      "ac-4-7-unmatched",
    );

    const unmatched = await postSignedWebhook(
      {
        event: "completed",
        data: { railReference: submitted.railReference, transferId },
      },
      "evt-ac-4-7-unmatched",
    );
    expect(unmatched.status).toBe(200);
    expect(unmatched.json.outcome).toBe("unmatched");
    expect((await transferStatus(transferId)).status).toBe("pending");

    const retry = await postJson(body, "ac-4-7-unmatched");
    expect(retry.status).toBe(201);
    expect((await transferStatus(transferId)).status).toBe("completed");
    expect(await countLedgerKinds(transferId, "settlement")).toBe(1);

    const replay = await postSignedWebhook(
      {
        event: "completed",
        data: { railReference: submitted.railReference, transferId },
      },
      "evt-ac-4-7-unmatched",
    );
    expect(replay.json.duplicate).toBe(true);
    expect(await countLedgerKinds(transferId, "settlement")).toBe(1);
  });
});

describe("AC-4.8 simulator controls and book transfers", () => {
  it("AC-4.8 POST and GET /api/simulator/events deliver and list signed webhooks", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1220 }), "ac-4-8-trigger");
    const triggered = await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    expect(triggered.status).toBe(200);
    const listed = await listSimulatorEvents();
    expect(listed.status).toBe(200);
    const events = listed.json.events as Array<{ transferId: string; deliveries: Array<{ responseStatus: number }> }>;
    const match = events.find((event) => event.transferId === created.json.id);
    expect(match).toBeDefined();
    expect(match!.deliveries.some((delivery) => delivery.responseStatus === 200)).toBe(true);
  });

  it("AC-4.8 Demo Controls disabled returns 404 for simulator endpoints", async () => {
    process.env.DEMO_CONTROLS_ENABLED = "false";
    const created = await postJson(eftCreditBody({ amountCents: 1230 }), "ac-4-8-disabled");
    const triggered = await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    expect(triggered.status).toBe(404);
    const listed = await listSimulatorEvents();
    expect(listed.status).toBe(404);
  });

  it("AC-4.8 book transfer completes immediately and emits no rail webhook", async () => {
    const beforeEvents = await countRows("simulator_events");
    const beforeWebhooks = await webhookCount();
    const book = await postJson(
      {
        rail: "book",
        amountCents: 1240,
        currency: "CAD",
        sourceAccountId: "acct_payroll",
        destinationAccountId: "acct_reserve",
      },
      "ac-4-8-book",
    );
    expect(book.status).toBe(201);
    expect(book.json.status).toBe("completed");
    await deliverDue();
    expect(await countRows("simulator_events")).toBe(beforeEvents);
    expect(await webhookCount()).toBe(beforeWebhooks);
  });

  it("AC-4.8 malformed JSON with a valid signature returns 400", async () => {
    const body = "{not-json";
    const response = await postWebhookRaw({
      body,
      eventId: "evt-ac-4-8-malformed",
      signature: signRailWebhook(body, process.env.RAIL_WEBHOOK_SECRET ?? ""),
    });
    expect(response.status).toBe(400);
  });
});

describe("AC-4.9 ledger invariants", () => {
  it("AC-4.9 every webhook scenario leaves balanced layers and unique transfer kinds", async () => {
    await assertLedgerInvariants();
    const pool = getPool();
    const dupes = await pool.query<{ transfer_id: string; kind: string; count: string }>(
      `SELECT transfer_id, kind, count(*)::text AS count
       FROM ledger_transactions
       WHERE transfer_id IS NOT NULL
       GROUP BY transfer_id, kind
       HAVING count(*) > 1`,
    );
    expect(dupes.rows).toEqual([]);
  });
});

describe("KAN-7 carry-overs", () => {
  it("carry-over scheduled Interac autodeposit fires as a signed deposited webhook", async () => {
    process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS = "0";
    const created = await postJson(
      interacCreditBody({ amountCents: 1260, deliveryMode: "autodeposit" }),
      "carry-interac-autodeposit",
    );
    expect(created.status).toBe(201);
    await deliverDue();
    expect((await transferStatus(String(created.json.id))).status).toBe("completed");
    process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS = "60000";
  });

  it("carry-over applyOutcome stays a no-op on pending transfers because settlement is webhook-only", async () => {
    const created = await postJson(eftCreditBody({ amountCents: 1270 }), "carry-apply-outcome");
    const { transferService } = createServices();
    const result = await transferService.applyOutcome({
      transferId: String(created.json.id),
      outcome: "completed",
    });
    expect(result.applied).toBe(false);
    expect((await transferStatus(String(created.json.id))).status).toBe("pending");
    await triggerSimulator({ transferId: created.json.id, outcome: "completed" });
    expect((await transferStatus(String(created.json.id))).status).toBe("completed");
  });

  it("carry-over idempotent replay after cancel returns the cached 201 pending snapshot", async () => {
    const body = interacCreditBody({ amountCents: 1280 });
    const created = await postJson(body, "carry-replay-cancel");
    expect(created.json.status).toBe("pending");
    const cancelled = await cancelTransfer(String(created.json.id));
    expect(cancelled.json.status).toBe("cancelled");
    const replay = await postJson(body, "carry-replay-cancel");
    expect(replay.status).toBe(201);
    expect(replay.json.status).toBe("pending");
    expect(replay.json).toEqual(created.json);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await transferStatus(String(created.json.id))).status).toBe("cancelled");
  });

  it("carry-over cancel drops scheduled simulator events", async () => {
    const created = await postJson(
      interacCreditBody({ amountCents: 1290, deliveryMode: "autodeposit" }),
      "carry-drop-scheduled",
    );
    await cancelTransfer(String(created.json.id));
    const pool = getPool();
    const sim = await pool.query<{ auto_outcome: string | null; deliver_at: Date | null; state: string }>(
      `SELECT auto_outcome, deliver_at, state FROM simulator_transfers WHERE transfer_id = $1`,
      [created.json.id],
    );
    expect(sim.rows[0]?.state).toBe("cancelled");
    expect(sim.rows[0]?.auto_outcome).toBeNull();
    expect(sim.rows[0]?.deliver_at).toBeNull();
  });

  it("carry-over cron deliver-events requires CRON_SECRET and delivers due events", async () => {
    const denied = await cronDeliverEvents();
    expect(denied.status).toBe(401);
    const allowed = await cronDeliverEvents(`Bearer ${process.env.CRON_SECRET}`);
    expect(allowed.status).toBe(200);
  });
});
