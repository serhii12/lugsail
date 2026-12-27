import { type APIRequestContext, expect } from "@playwright/test";

// The cron trigger, which nothing fires by itself on this machine. It answers when the run ends.
export const runSchedule = async (request: APIRequestContext): Promise<void> => {
  expect((await request.get("/cdn-cgi/local/scheduled")).status()).toBe(200);
};
