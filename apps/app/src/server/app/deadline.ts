// The time limits of one request, counted from its start.
import type { Context } from "hono";

import type { AppEnv } from "./env.ts";

// Covers everything, also calls to other services. Nothing new starts after it.
const WORK_MS = 15_000;

// Extra time to save or free an idempotency key. Its handler still stops at the deadline.
export const SAVE_MS = 3_000;

// Must stay below CLAIM_LAPSE_MS, or a retry could take over the key of a request that still runs.
export const LONGEST_REQUEST_MS = WORK_MS + SAVE_MS;

export class DeadlineExceeded extends Error {
  override readonly name = "DeadlineExceeded";

  constructor() {
    super("The request ran out of time");
  }
}

// Says whether the work ended before the deadline. Stops waiting for it then, and never starts it
// after.
export const endsInTime = async (
  { var: { deadline, signal } }: Context<AppEnv>,
  work: () => Promise<void>,
): Promise<boolean> => {
  if (Date.now() >= deadline) {
    return false;
  }

  const expired = Promise.withResolvers<boolean>();

  signal.addEventListener("abort", () => expired.resolve(false), { once: true });

  // The clock decides, because a timer can fire late.
  return Promise.race([work().then(() => Date.now() < deadline), expired.promise]);
};

// Runs the rest of the request, then closes what it used. Waits for neither past the deadline: a
// frozen database connection takes seconds to close, and the platform drops it with the request.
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
    await Promise.race([close(), expired.promise]);
    timers.forEach(clearTimeout);
  }
};
