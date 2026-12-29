import { type APIRequestContext, expect } from "@playwright/test";

// It answers when the run ends.
export const runSchedule = async (request: APIRequestContext): Promise<void> => {
  expect((await request.get("/cdn-cgi/local/scheduled")).status()).toBe(200);
};
