import { expect, test } from "@playwright/test";

test("pay on the page of Stripe, watch it being made, and see it with no reload", async ({
  page,
}) => {
  await page.goto("/__e2e/shop");
  await page.getByRole("button", { name: "Buy a print" }).click();
  await expect(page).toHaveURL(/\/__e2e\/stripe\/pay\/cs_test_/u);

  await page.getByRole("button", { name: "Pay" }).click();
  await expect(page).toHaveURL(/\/__e2e\/order\?id=[\w-]{43}$/u);

  const heading = page.getByRole("heading", { level: 1 });

  await expect(heading).toHaveText("Being made");
  // Only a page that was not loaded again still has it.
  await page.evaluate(() => Object.assign(globalThis, { stayed: true }));
  await expect(heading).toHaveText("Print for Ana", { timeout: 20_000 });
  expect(await page.evaluate(() => "stayed" in globalThis)).toBe(true);

  const orderPage = page.url();

  await page.goto("/__e2e/mail");
  await page
    .getByRole("listitem")
    .filter({ hasText: "ana@example.com" })
    .first()
    .getByRole("link")
    .click();
  await expect(page.locator(`a[href="${orderPage}"]`)).toHaveCount(1);
});

test("the address after Checkout opens nothing that was not paid", async ({ page, request }) => {
  await page.goto("/__e2e/shop");
  await page.getByRole("button", { name: "Buy a print" }).click();
  await expect(page).toHaveURL(/\/__e2e\/stripe\/pay\/cs_test_/u);
  await page.goto("/__e2e/shop");

  const answer = await request.post("/__e2e/api/public/prints", {
    headers: { "idempotency-key": crypto.randomUUID(), "x-pay-with": "checkout" },
    data: { name: "Ana" },
  });

  const { payment }: { payment: { id: string } } = await answer.json();

  await page.goto(`/__e2e/order?id=${payment.id}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Not paid yet");
  expect((await request.get(`/__e2e/api/public/prints?id=${payment.id}`)).status()).toBe(409);
});
