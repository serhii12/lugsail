import type { APIRequestContext } from "@playwright/test";

// The server runs its schedule itself, and takes a new job at once.
export const runSchedule = (_request: APIRequestContext): Promise<void> => Promise.resolve();
