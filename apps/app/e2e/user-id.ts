import { expect, type Page } from "@playwright/test";

export const userIdOf = async (page: Page): Promise<string> => {
  const response = await page.request.get("/api/v1/me");

  expect(response.status()).toBe(200);

  const { userId } = await response.json();

  expect(userId).toMatch(/^[\da-f-]{36}$/u);

  return String(userId);
};
