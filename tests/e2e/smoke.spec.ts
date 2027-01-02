import { expect, test } from "@playwright/test";

test("smoke: home page renders the Canadian Payment Rails POC heading", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Canadian Payment Rails POC" })).toBeVisible();
});

test("smoke: GET /api/accounts returns seeded customer accounts", async ({ request }) => {
  const response = await request.get("/api/accounts");
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { accounts: Array<{ id: string; currency: string }> };
  expect(body.accounts.length).toBeGreaterThan(0);
  expect(body.accounts.every((account) => account.currency === "CAD")).toBe(true);
});

test("smoke: signed webhook round trip settles a pending EFT credit", async ({ request }) => {
  const created = await request.post("/api/transfers", {
    headers: { "Idempotency-Key": `e2e-webhook-${Date.now()}` },
    data: {
      rail: "eft",
      direction: "credit",
      amountCents: 1100,
      currency: "CAD",
      sourceAccountId: "acct_operating",
      cpaTransactionCode: "450",
      counterparty: {
        name: "Demo Vendor",
        routingNumber: "000494480",
        accountNumber: "0001007",
      },
    },
  });
  expect(created.status()).toBe(201);
  const transfer = (await created.json()) as { id: string; status: string };
  expect(["pending", "completed"]).toContain(transfer.status);

  const triggered = await request.post("/api/simulator/events", {
    data: { transferId: transfer.id, outcome: "completed" },
  });
  expect(triggered.ok()).toBeTruthy();

  const listed = await request.get("/api/simulator/events");
  expect(listed.ok()).toBeTruthy();
  const events = (await listed.json()) as {
    events: Array<{ transferId: string; deliveries: Array<{ responseStatus: number | null }> }>;
  };
  const match = events.events.find((event) => event.transferId === transfer.id);
  expect(match).toBeDefined();
  expect(match!.deliveries.some((delivery) => delivery.responseStatus === 200)).toBe(true);
});
