import { expect, test } from "@playwright/test";

import { runSchedule } from "#hosting/e2e";

test("closing the tab loses nothing: the mail comes, and its link shows the report", async ({
  browser,
  request,
}) => {
  const reader = `${crypto.randomUUID()}@reader.test`;
  const tab = await browser.newPage();

  await tab.goto("/");

  const id = await tab.evaluate(async (email) => {
    const response = await fetch("/__e2e/api/public/reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ana", email }),
    });

    const made: { readonly id: string } = await response.json();

    return made.id;
  }, reader);

  await tab.goto(`/__e2e/report?id=${id}`);
  await expect(tab.getByRole("heading", { level: 1 })).toHaveText(
    /^(?:Being made|Report for Ana)$/u,
  );
  await tab.close();

  await runSchedule(request);

  const inbox = await browser.newPage();

  const mail = inbox.getByRole("listitem").filter({ hasText: reader }).getByRole("link");

  await expect(async () => {
    await inbox.goto("/__e2e/mail");
    await expect(mail).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await mail.click();
  await inbox.getByRole("link").click();
  await expect(inbox).toHaveURL(`/__e2e/report?id=${id}`);
  await expect(inbox.getByRole("heading", { level: 1 })).toHaveText("Report for Ana");
  await inbox.close();
});
