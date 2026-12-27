import { Cause, Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  action,
  type Call,
  execute,
  implement,
  noInput,
  Refused,
} from "../../src/server/business/action/action.ts";
import {
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { publicCall } from "../support/calls.ts";

const actions = {
  make: action({
    name: "make_card",
    does: "Make a card.",
    allowed: "anyone",
    once: true,
    costs: true,
    input: noInput,
    output: Schema.Struct({ text: Schema.String.check(Schema.isMaxLength(5)) }),
    refuses: ["full"],
  }),
};

interface Case {
  readonly work?: Effect.Effect<{ readonly text: string }, Refused<"full">>;
  readonly check?: Effect.Effect<boolean>;
  // The database refuses to save an answer, but not that there is none.
  readonly isFull?: boolean;
  readonly hasLittleTime?: boolean;
}

const HI = Effect.succeed({ text: "hi" });

// What the gate did to the key after the claim, and what a second call with it gets at once.
const keyAfter = async ({ work = HI, check, isFull = false, hasLittleTime = false }: Case) => {
  const did: string[] = [];
  const runs = { count: 0 };

  const ready = implement(actions, {
    make: () =>
      Effect.suspend(() => {
        runs.count += 1;

        return runs.count === 1 ? work : HI;
      }),
  });

  const watched = Layer.effect(IdempotencyStore)(
    IdempotencyStore.use((store) =>
      Effect.succeed<IdempotencyContract>({
        ...store,
        complete: (...[owner, key, claimId, answer]) => {
          did.push(`save ${JSON.stringify(answer)}`);

          return isFull && answer !== ""
            ? Effect.die(new Error("too large"))
            : store.complete(owner, key, claimId, answer);
        },
        release: (...asked) => {
          did.push("free");

          return store.release(...asked);
        },
      }),
    ),
  ).pipe(Layer.provide(memoryIdempotencyStore()));

  const call: Call = { ...publicCall(), idempotencyKey: crypto.randomUUID() };

  const send = (change: Partial<Call>) =>
    Effect.runPromise(
      execute(ready.make, { ...call, ...change }, {}).pipe(
        Effect.exit,
        Effect.map(
          Exit.match({
            onSuccess: ({ text }) => text,
            onFailure: (cause) => {
              const failed = Cause.squash(cause);

              return failed instanceof Refused ? failed.code : "broke";
            },
          }),
        ),
        Effect.provide(watched),
      ),
    );

  const first = await send({
    ...(check !== undefined && { passesBotCheck: check }),
    ...(hasLittleTime && { deadline: Date.now() + 100 }),
  });

  const after = [...did];

  return { first, after, again: await send({}), runs: runs.count };
};

const full = Effect.fail(new Refused("full"));

describe("the key of an action", () => {
  it.each<[string, Case, Awaited<ReturnType<typeof keyAfter>>]>([
    [
      "is free when the check before the work refuses",
      { check: Effect.succeed(false) },
      { first: "bot-check-failed", after: ["free"], again: "hi", runs: 1 },
    ],
    [
      "is free when the check before the work breaks",
      { check: Effect.die(new Error("broken")) },
      { first: "broke", after: ["free"], again: "hi", runs: 1 },
    ],
    [
      "is free when the time ends before the work starts",
      { check: Effect.never, hasLittleTime: true },
      { first: "broke", after: ["free"], again: "hi", runs: 1 },
    ],
    [
      "is free when the work refuses",
      { work: full },
      { first: "full", after: ["free"], again: "hi", runs: 2 },
    ],
    [
      "is left to lapse when the work breaks",
      { work: Effect.die(new Error("broken")) },
      { first: "broke", after: [], again: "idempotency-key-in-use", runs: 1 },
    ],
    [
      "is left to lapse when the work fails and gives no reason",
      { work: Effect.failCause(Cause.empty) },
      { first: "broke", after: [], again: "idempotency-key-in-use", runs: 1 },
    ],
    [
      "is left to lapse when the work refuses and breaks",
      { work: full.pipe(Effect.ensuring(Effect.die(new Error("broken")))) },
      { first: "full", after: [], again: "idempotency-key-in-use", runs: 1 },
    ],
    [
      "is left to lapse when the time ends while the work runs",
      { work: Effect.never, hasLittleTime: true },
      { first: "broke", after: [], again: "idempotency-key-in-use", runs: 1 },
    ],
    [
      "keeps the answer",
      {},
      { first: "hi", after: ['save "{\\"text\\":\\"hi\\"}"'], again: "hi", runs: 1 },
    ],
    [
      "keeps that there is no answer when the answer does not fit",
      { work: Effect.succeed({ text: "too long" }) },
      { first: "broke", after: ['save ""'], again: "broke", runs: 1 },
    ],
    [
      "keeps that there is no answer when the answer cannot be saved",
      { isFull: true },
      {
        first: "broke",
        after: ['save "{\\"text\\":\\"hi\\"}"', 'save ""'],
        again: "broke",
        runs: 1,
      },
    ],
  ])("%s", async (_case, given, expected) => {
    expect(await keyAfter(given)).toEqual(expected);
  });
});
