import type { Held, JobMove } from "../store.ts";
import { StepFailed } from "./step-failed.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const MAX_TRIES = 8;

// Before the second try, the third, and so on.
const WAITS = [15 * SECOND, MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, 12 * HOUR];

// Another service, such as Resend, forgets an idempotency key after 24 hours. A try after that could do
// the work twice. So the last try is planned an hour before, and one that comes late does not run.
const LAST_TRY_MS = 23 * HOUR;
const TOO_LATE_MS = LAST_TRY_MS + 30 * MINUTE;

const CODE = /^[a-z][a-z0-9-]{0,63}$/u;

// Why this try must not run, or null.
export const whyNotTry = ({ tries, firstTriedAt }: Held, now: number): StepFailed | null => {
  if (tries > MAX_TRIES) {
    return new StepFailed({ outcome: "give-up", code: "runner-lost" });
  }

  return now - firstTriedAt > TOO_LATE_MS
    ? new StepFailed({ outcome: "give-up", code: "too-late" })
    : null;
};

// A code that anyone may read, whatever the step wrote there.
export const safeCode = ({ code }: StepFailed): string => (CODE.test(code) ? code : "step-failed");

// `jitter` is from 0 to 1, so that jobs that failed together do not all come back together.
export const moveAfterFailure = (
  { tries, firstTriedAt }: Held,
  failed: StepFailed,
  { now, jitter }: { readonly now: number; readonly jitter: number },
): JobMove => {
  const wait = WAITS[tries - 1];
  const wanted = now + Math.max(failed.afterMs ?? 0, (wait ?? 0) * (1 + jitter / 10));
  const at = Math.min(wanted, firstTriedAt + LAST_TRY_MS);

  return failed.outcome === "retry" && wait !== undefined && at > now
    ? { to: "retry", at: Math.ceil(at) }
    : { to: "failed", failure: safeCode(failed) };
};
