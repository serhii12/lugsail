import type { AgainWindow, Held, JobMove } from "../store.ts";
import { StepFailed } from "./step-failed.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const MAX_TRIES = 8;

// Before the second try, the third, and so on.
const WAITS = [15 * SECOND, MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, 12 * HOUR];

// Another service, such as Resend, forgets an idempotency key after 24 hours. A try after that could do
// the work twice. So no try starts later than an hour before that.
export const LAST_TRY_MS = 23 * HOUR;

// How a step that failed starts again. The key of a younger one still works, so it keeps its last try.
export const windowOf = (firstTriedAt: number | null, now: number): AgainWindow =>
  firstTriedAt !== null && now - firstTriedAt < LAST_TRY_MS ? "kept" : "new";

const CODE = /^[a-z][a-z0-9-]{0,63}$/u;

// Why this try must not run, or null. A claim can come back late, so the end of the run counts again.
export const whyNotTry = (
  { tries, firstTriedAt, timeoutMs }: Held,
  { now, endsAt }: { readonly now: number; readonly endsAt: number },
): StepFailed | null => {
  if (tries > MAX_TRIES) {
    return new StepFailed({ outcome: "give-up", code: "runner-lost" });
  }

  if (now - firstTriedAt > LAST_TRY_MS) {
    return new StepFailed({ outcome: "give-up", code: "too-late" });
  }

  return now + timeoutMs > endsAt
    ? new StepFailed({ outcome: "not-here", code: "no-time-left", afterMs: 0 })
    : null;
};

// Short during a deploy, and longer for a job that nobody can run. Short again near the stop, so that the
// job ends there with the reason.
const waitForAnother = (firstTriedAt: number, now: number): number => {
  const [passed, left] = [now - firstTriedAt, firstTriedAt + LAST_TRY_MS - now];

  return Math.max(MINUTE, Math.min(HOUR, passed, left / 2));
};

// A code that anyone may read, whatever the step wrote there.
export const safeCode = ({ code }: Pick<StepFailed, "code">): string =>
  CODE.test(code) ? code : "step-failed";

// `jitter` is from 0 to 1, so that jobs that failed together do not all come back together.
export const moveAfterFailure = (
  { tries, firstTriedAt }: Held,
  failed: StepFailed,
  { now, jitter }: { readonly now: number; readonly jitter: number },
): JobMove => {
  const wait = WAITS[tries - 1];

  // The hold is what makes it wait. The minute is for a job that was let go in the meantime.
  if (failed.outcome === "on-hold") {
    return { to: "back", at: now + MINUTE };
  }

  if (failed.outcome === "not-here") {
    const at = now + (failed.afterMs ?? waitForAnother(firstTriedAt, now));

    return at > firstTriedAt + LAST_TRY_MS
      ? { to: "failed", failure: safeCode(failed) }
      : { to: "back", at: Math.ceil(at) };
  }

  if (failed.outcome === "give-up" || wait === undefined) {
    return { to: "failed", failure: safeCode(failed) };
  }

  const at = Math.ceil(now + Math.max(failed.afterMs ?? 0, wait * (1 + jitter / 10)));

  // The other service may ask for a longer wait than there is. A try before its end would be refused.
  return at > firstTriedAt + LAST_TRY_MS
    ? { to: "failed", failure: "too-late" }
    : { to: "retry", at };
};
