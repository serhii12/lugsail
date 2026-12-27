import type { Page } from "@playwright/test";

// Who the server says is signed in, with the cookies of this page.
export const userIdOf = async (page: Page): Promise<string> => {
  const { userId } = await (await page.request.get("/api/v1/me")).json();

  return String(userId);
};
