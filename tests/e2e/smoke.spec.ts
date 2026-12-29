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
