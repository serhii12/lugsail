import { Cause, Clock, Effect, Exit } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import { IdempotencyStore, type KeyOwner, NO_OWNER } from "../../idempotency/idempotency.ts";
import type { Action, Allowed, Call, GateCode } from "../action.ts";
import type { Admitted } from "./gate.ts";
import { inTime, waitUntil } from "./in-time.ts";
import { Refused } from "./refused.ts";

const KEY = /^[!-~]{8,255}$/u;

// What crypto.randomUUID() gives (version 4), or version 7, in lower case only: the store tells the
// cases apart, so a second form of one key would run the action again.
const PUBLIC_KEY = /^[\da-f]{8}-[\da-f]{4}-[47][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u;

// The form of a key. Whoever has the key of a public action gets its answer, so nobody may guess it.
export const keyPatternOf = (allowed: Allowed): RegExp => (allowed === "anyone" ? PUBLIC_KEY : KEY);

// Saved when the action ran, but its answer is lost. No JSON is empty.
const NO_ANSWER = "";

// How the work with a claimed key can end.
type WorkEnd =
  // Something before the work refused, broke or took too long.
  | "not-started"
  | "refused"
  // It may have written.
  | "broke"
  | "answered"
  // It ran to its end, and its answer is broken or cannot be saved.
  | "answer-lost";

// A free key runs the action again at once. One that is left lapses, and only the same input can take it
// over then. One with an answer, or with none, does not run it again for as long as it is kept.
type KeyAfter = "free" | "left" | "answer" | "no-answer";

const KEY_AFTER: Readonly<Record<WorkEnd, KeyAfter>> = {
  "not-started": "free",
  refused: "free",
  broke: "left",
  answered: "answer",
  "answer-lost": "no-answer",
};

class AnswerLost extends Error {
  override readonly name = "AnswerLost";
}

interface Claimed {
  readonly owner: KeyOwner;
  readonly key: string;
  readonly fingerprint: string;
  readonly deadline: number;
}

interface Answers<E, R> {
  // Runs before the work, and writes nothing.
  readonly check: Effect.Effect<void, E, R>;
  // Fails when the action did not run to its end. Gives a failure when only its answer is broken.
  readonly work: Effect.Effect<Exit.Exit<string>, E, R>;
  // Makes the answer of today from the one that was saved.
  readonly again: (saved: string) => Effect.Effect<string>;
}

// A refusal promises that nothing was written. After any other failure, also one that gives no
// reason, the work may have written.
const isRefusal = ({ reasons }: Cause.Cause<unknown>): boolean =>
  reasons.length > 0 && reasons.every(Cause.isFailReason);

const endOf = (hasStarted: boolean, cause: Cause.Cause<unknown>): WorkEnd => {
  if (!hasStarted) {
    return "not-started";
  }

  return isRefusal(cause) ? "refused" : "broke";
};

// Cannot be interrupted, so the key is saved, freed or left to lapse, also after the deadline. The
// claim and the work have no such extra time.
const withClaim = <E, R>(
  { owner, key, fingerprint, deadline }: Claimed,
  { check, work, again }: Answers<E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const store = yield* IdempotencyStore;
      const now = yield* Clock.currentTimeMillis;
      // A late claim is kept, so that it is freed below.
      const claim = yield* waitUntil(deadline, store.claim(owner, key, fingerprint, now));

      if (claim.state === "replay") {
        return yield* claim.answer === NO_ANSWER
          ? Effect.die(new AnswerLost())
          : again(claim.answer);
      }

      if (claim.state === "in-progress") {
        // The clock again, because the claim may have waited.
        const wait = claim.lapsesAt - (yield* Clock.currentTimeMillis);

        return yield* Effect.fail(
          new Refused("idempotency-key-in-use", {
            retryAfterSeconds: Math.max(1, Math.ceil(wait / 1_000)),
          }),
        );
      }

      if (claim.state === "mismatch") {
        return yield* Effect.fail(new Refused("idempotency-key-reused"));
      }

      let hasStarted = false;

      const tracked = Effect.suspend(() => {
        hasStarted = true;

        return work;
      });

      const save = (answer: string) => store.complete(owner, key, claim.claimId, answer);

      const settleKey = (end: WorkEnd, answer = NO_ANSWER): Effect.Effect<void> => {
        const settled: Readonly<Record<KeyAfter, () => Effect.Effect<void>>> = {
          free: () => store.release(owner, key, claim.claimId),
          left: () => Effect.void,
          answer: () => save(answer),
          "no-answer": () => save(NO_ANSWER),
        };

        return settled[KEY_AFTER[end]]();
      };

      const ran = yield* inTime(deadline, Effect.andThen(check, tracked)).pipe(
        Effect.onError((cause) => settleKey(endOf(hasStarted, cause))),
      );

      yield* (
        Exit.isSuccess(ran) ? settleKey("answered", ran.value) : settleKey("answer-lost")
      ).pipe(Effect.onError(() => settleKey("answer-lost")));

      return yield* ran;
    }),
  );

// Runs the work, or gives the answer of an earlier run with the same key.
export const once = <E, R>(
  { name, allowed, once: isRequired }: Action,
  { idempotencyKey: key, deadline }: Call,
  { caller, input }: Admitted,
  answers: Answers<E, R>,
): Effect.Effect<string, E | Refused<GateCode>, R | IdempotencyStore> => {
  if (key === null && isRequired !== true) {
    return Effect.flatten(inTime(deadline, Effect.andThen(answers.check, answers.work)));
  }

  const owner = "user" in caller ? caller.user.userId : NO_OWNER;
  const tenant = "membership" in caller ? caller.membership.tenantId : null;

  if (key === null || !keyPatternOf(allowed).test(key)) {
    return Effect.fail(new Refused("idempotency-key-required"));
  }

  return Effect.flatMap(
    Effect.promise(() => sha256Hex(JSON.stringify([name, tenant, input]))),
    (fingerprint) => withClaim({ owner, key, fingerprint, deadline }, answers),
  );
};
