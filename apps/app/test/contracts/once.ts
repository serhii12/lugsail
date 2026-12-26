import type { Schema } from "effect";
import { Effect, Layer, SchemaAST } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Action,
  type Call,
  execute,
  type Ready,
} from "../../src/server/business/action/action.ts";
import {
  CLAIM_LAPSE_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";

type Input = Readonly<Record<string, Schema.Json>>;

export interface OnceCase<R> {
  readonly ready: Ready<Action, R>;
  // Who calls. Runs before each test, so it can first make what the action needs.
  readonly call: Effect.Effect<Call, never, R>;
  readonly input: Input;
  // Every field of the input, optional ones too, each with another value than in `input`.
  readonly other: Input;
  // How many things the action has made so far, as the stores know it.
  readonly effects: (call: Call) => Effect.Effect<number, never, R>;
}

const changeGate = (change: (store: IdempotencyContract) => IdempotencyContract) =>
  Layer.effect(IdempotencyStore)(IdempotencyStore.use((store) => Effect.succeed(change(store))));

// As if every claim had lapsed or expired, so each call runs, also a repeated one.
const forgetsKeys = changeGate(() => ({
  claim: () => Effect.sync(() => ({ state: "claimed", claimId: crypto.randomUUID() })),
  complete: () => Effect.void,
  release: () => Effect.void,
}));

const cannotSave = changeGate((store) => ({
  ...store,
  complete: () => Effect.die("The answer cannot be saved"),
}));

export const afterTheLapse = changeGate((store) => ({
  ...store,
  claim: (owner, key, fingerprint, now) =>
    store.claim(owner, key, fingerprint, now + CLAIM_LAPSE_MS),
}));

// Gives each call its own services, as each request has.
export const runWith =
  <R>(services: () => Layer.Layer<R>) =>
  <A, E>(program: Effect.Effect<A, E, R>): Promise<A> =>
    Effect.runPromise(Effect.provide(program, services()));

const REUSED = { code: "idempotency-key-reused" };

export const onceWithoutContract = (
  actions: Iterable<Action>,
  cases: ReadonlyArray<{ readonly ready: { readonly action: Action } }>,
): ReadonlyArray<string> => {
  const covered = new Set(cases.map(({ ready }) => ready.action));

  return [...actions].flatMap((action) =>
    action.once === true && !covered.has(action)
      ? [`${action.name} is not in test/contracts/once-actions.ts`]
      : [],
  );
};

// What every `once` action and its stores must hold. `services` is read late, because a real
// database is opened in beforeAll.
export const onceContract = <R>(
  { ready, call, input, other, effects }: OnceCase<R>,
  services: () => Layer.Layer<NoInfer<R> | IdempotencyStore>,
) =>
  describe(`${ready.action.name}, which has one effect for one key`, () => {
    const run = runWith(services);

    const start = async () => {
      const caller = { ...(await run(call)), idempotencyKey: crypto.randomUUID() };
      const before = await run(effects(caller));

      const program = (sent: Input) =>
        execute(ready, caller, sent).pipe(
          Effect.catchTag("Refused", ({ code }) => Effect.succeed({ code })),
        );

      return {
        made: async () => (await run(effects(caller))) - before,
        send: (sent = input) => run(program(sent)),
        sendVia: (gate: typeof forgetsKeys, sent = input) =>
          run(Effect.provide(program(sent), gate)),
      };
    };

    it("finds what it made when the first answer was lost, and then repeats that answer", async () => {
      const { made, send, sendVia } = await start();

      await expect(sendVia(cannotSave)).rejects.toThrow("cannot be saved");
      expect(await send()).toEqual({ code: "idempotency-key-in-use" });
      expect(await made()).toBe(1);

      const answer = await sendVia(afterTheLapse);

      expect(answer).not.toHaveProperty("code");
      expect(await send()).toEqual(answer);
      expect(await made()).toBe(1);
    });

    it("has one effect when the gate forgot the key, also for calls at once", async () => {
      const { made, sendVia } = await start();

      const answers = await Promise.all(Array.from({ length: 5 }, () => sendVia(forgetsKeys)));

      answers.push(await sendVia(forgetsKeys));

      expect(answers[0]).not.toHaveProperty("code");
      expect(answers).toEqual(answers.map(() => answers[0]));
      expect(await made()).toBe(1);
    });

    it("refuses the key for another input when the gate forgot it, whichever field differs", async () => {
      const { made, sendVia } = await start();
      const { ast } = ready.action.input;
      const encoded = SchemaAST.toEncoded(ast);
      const fields = SchemaAST.isObjects(encoded) ? encoded.propertySignatures : [];

      expect(new Set(Object.keys(other))).toEqual(new Set(fields.map(({ name }) => name)));

      await sendVia(forgetsKeys);

      const answers = await Promise.all(
        Object.entries(other).map(async ([field, value]) => [
          field,
          await sendVia(forgetsKeys, { ...input, [field]: value }),
        ]),
      );

      expect(answers).toEqual(Object.keys(other).map((field) => [field, REUSED]));
      expect(await made()).toBe(1);
    });
  });
