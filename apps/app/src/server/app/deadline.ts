import type { Context } from "hono";

import { DeadlineExceeded } from "../foundation/deadline-exceeded.ts";
import type { AppEnv } from "./env.ts";

// Covers calls to other services too. Nothing new starts after it.
const WORK_MS = 15_000;

// Only to save or free an idempotency key.
const SAVE_MS = 3_000;

// Must stay below CLAIM_LAPSE_MS, or a retry could take over the key of a request that still runs.
export const LONGEST_REQUEST_MS = WORK_MS + SAVE_MS;

// Waits for neither past the deadline: a frozen database connection takes seconds to close, and the
// platform drops it with the request.
export const withinDeadline = async (
  c: Context<AppEnv>,
  next: () => Promise<void>,
  close: () => Promise<void>,
): Promise<void> => {
  const started = Date.now();
  const stop = new AbortController();
  const expired = Promise.withResolvers<void>();

  c.set("deadline", started + WORK_MS);
  c.set("signal", stop.signal);

  const timers = [
    setTimeout(() => {
      stop.abort(new DeadlineExceeded());

      if (c.var.holdsKey !== true) {
        expired.resolve();
      }
    }, WORK_MS),
    setTimeout(expired.resolve, LONGEST_REQUEST_MS),
  ];

  // The clock decides, because a timer can fire late.
  const finished = async (): Promise<boolean> => {
    await next();

    return Date.now() - started < (c.var.holdsKey === true ? LONGEST_REQUEST_MS : WORK_MS);
  };

  try {
    if (!(await Promise.race([finished(), expired.promise.then(() => false)]))) {
      throw new DeadlineExceeded();
    }
  } finally {
    // A database that did not answer does not confirm a close either, so then the answer does not wait.
    await Promise.race([close(), c.var.unanswered === true ? Promise.resolve() : expired.promise]);
    timers.forEach(clearTimeout);
  }
};
