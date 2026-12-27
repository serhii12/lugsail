import type { Schema } from "effect";
import { Effect, Layer, Predicate, SchemaAST } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Action,
  type Call,
  execute,
  type Ready,
  type User,
} from "../../src/server/business/action/action.ts";
import {
  CLAIM_LAPSE_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { userCalled } from "../support/calls.ts";

type Input = Readonly<Record<string, Schema.Json>>;

export interface Asked {
  readonly call: Call;
  readonly input: Input;
}

export interface OnceCase<R> {
  readonly ready: Ready<Action, R>;
  // Lets this user call, and first makes what the action needs. An action in a tenant gets a new
  // tenant each time, or the one of `beside`.
  readonly call: (user: User, beside: Call | null) => Effect.Effect<Call, never, R>;
  readonly input: Input;
  // Every field of the input, optional ones too, each with another value than in `input`.
  readonly other: Input;
  // How many things the action has made so far, as the stores know it.
  readonly effects: (call: Call) => Effect.Effect<number, never, R>;
  // How many things it has done at other services so far. Leave it out when it calls none.
  readonly outside?: () => number;
  // What gets each refusal that the action declares, except for idempotency-key-reused.
  readonly refused: Readonly<Record<string, Effect.Effect<Asked, never, R>>>;
}

interface KeyTable {
  readonly table: string;
  readonly rows: number;
  // True when an index refuses a second row with the same key.
  readonly isUnique: boolean;
}

// Every table of the database that holds this key.
export type FindKey = (key: string) => Promise<ReadonlyArray<KeyTable>>;

const changeGate = (change: (store: IdempotencyContract) => IdempotencyContract) =>
  Layer.effect(IdempotencyStore)(IdempotencyStore.use((store) => Effect.succeed(change(store))));

// As if every claim had lapsed or expired, so each call runs, also a repeated one.
export const forgetsKeys = changeGate(() => ({
  claim: () => Effect.sync(() => ({ state: "claimed", claimId: crypto.randomUUID() })),
  complete: () => Effect.void,
  release: () => Effect.void,
  purge: () => Effect.void,
}));

const cannotSave = changeGate((store) => ({
  ...store,
  complete: () => Effect.die("The answer cannot be saved"),
}));

const afterTheLapse = changeGate((store) => ({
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

const isRefusal = Predicate.hasProperty("code");

const someone = () => userCalled(crypto.randomUUID());

const fieldsOf = ({ name, input }: Action): ReadonlyArray<PropertyKey> => {
  const encoded = SchemaAST.toEncoded(input.ast);

  if (!SchemaAST.isObjects(encoded)) {
    throw new Error(`${name}: the contract cannot read the fields of this input. Use a struct.`);
  }

  return encoded.propertySignatures.map((field) => field.name);
};

const refusalsOf = <R>({ name, refuses }: Action, refused: OnceCase<R>["refused"]) => {
  const declared = new Set(refuses.filter((code) => code !== REUSED.code));
  const wrong = declared.symmetricDifference(new Set(Object.keys(refused)));

  if (wrong.size > 0) {
    throw new Error(
      `${name}: \`refused\` must have a call for each refusal: ${[...wrong].join(", ")}`,
    );
  }

  return Object.entries(refused);
};

// An action with a price runs no store of its own. The orders of the payments keep its key.
export const onceWithoutContract = (
  actions: Iterable<Action>,
  cases: ReadonlyArray<{ readonly ready: { readonly action: Action } }>,
): ReadonlyArray<string> => {
  const covered = new Set(cases.map(({ ready }) => ready.action));

  return [...actions].flatMap((action) =>
    action.once === true && action.price === undefined && !covered.has(action)
      ? [`${action.name} is not in test/contracts/once-actions.ts`]
      : [],
  );
};

// What every `once` action and its stores must hold. `services` is read late, because a real
// database is opened in beforeAll. `findKey` is null for stores that are not a database.
export const onceContract = <R>(
  { ready, call, input, other, effects, outside, refused }: OnceCase<R>,
  services: () => Layer.Layer<NoInfer<R> | IdempotencyStore>,
  findKey: FindKey | null,
) =>
  describe(`${ready.action.name}, which has one effect for one key`, () => {
    const { allowed } = ready.action;
    const hasTenant = Array.isArray(allowed);
    const fields = fieldsOf(ready.action);
    const run = runWith(services);

    const NOTHING = { saved: 0, outside: 0 };
    const ONE = { saved: 1, outside: outside === undefined ? 0 : 1 };

    const callAs = (user: User, beside: Call | null = null) => run(call(user, beside));

    const start = async (from?: Call, idempotencyKey: string = crypto.randomUUID()) => {
      const caller = { ...(from ?? (await callAs(someone()))), idempotencyKey };

      const count = async () => ({
        saved: await run(effects(caller)),
        outside: outside?.() ?? 0,
      });

      const before = await count();

      const program = (sent: Input) =>
        execute(ready, caller, sent).pipe(
          Effect.catchTag("Refused", ({ code }) => Effect.succeed({ code })),
        );

      return {
        key: idempotencyKey,
        made: async () => {
          const now = await count();

          return { saved: now.saved - before.saved, outside: now.outside - before.outside };
        },
        send: (sent = input) => run(program(sent)),
        sendVia: (gate: typeof forgetsKeys, sent = input) =>
          run(Effect.provide(program(sent), gate)),
      };
    };

    it("finds what it made when the first answer was lost, and then repeats that answer", async () => {
      const { made, send, sendVia } = await start();

      await expect(sendVia(cannotSave)).rejects.toThrow("cannot be saved");
      expect(await send()).toEqual({ code: "idempotency-key-in-use" });
      expect(await made()).toEqual(ONE);

      const answer = await sendVia(afterTheLapse);

      expect(answer).not.toHaveProperty("code");
      expect(await send()).toEqual(answer);
      expect(await made()).toEqual(ONE);
    });

    // Nothing changes in between. After a change, the answer shows the thing as it is by then.
    it("has one effect when the gate forgot the key, and answers with what is saved now", async () => {
      const { made, sendVia } = await start();

      const answers = await Promise.all(Array.from({ length: 5 }, () => sendVia(forgetsKeys)));

      answers.push(await sendVia(forgetsKeys));

      expect(answers[0]).not.toHaveProperty("code");
      expect(answers).toEqual(answers.map(() => answers[0]));
      expect(await made()).toEqual(ONE);
    });

    it.runIf(findKey !== null)(
      "leaves one row with the key, and an index keeps it unique",
      async () => {
        const { key, sendVia } = await start();

        await sendVia(forgetsKeys);
        await sendVia(forgetsKeys);

        expect(await findKey?.(key)).toEqual([
          { table: expect.any(String), rows: 1, isUnique: true },
        ]);
      },
    );

    it("refuses the key for another input when the gate forgot it, whichever field differs", async () => {
      const { made, sendVia } = await start();

      expect(new Set(Object.keys(other))).toEqual(new Set(fields));

      await sendVia(forgetsKeys);

      const answers = await Promise.all(
        Object.entries(other).map(async ([field, value]) => [
          field,
          await sendVia(forgetsKeys, { ...input, [field]: value }),
        ]),
      );

      expect(answers).toEqual(Object.keys(other).map((field) => [field, REUSED]));
      expect(await made()).toEqual(ONE);
    });

    it.each(refusalsOf(ready.action, refused))(
      "writes nothing when it refuses with %s",
      async (code, asked) => {
        const { call: from, input: sent } = await run(asked);
        const { key, made, sendVia } = await start(from);

        expect(await sendVia(forgetsKeys, sent)).toEqual({ code });
        expect(await made()).toEqual(NOTHING);
        expect((await findKey?.(key)) ?? []).toEqual([]);
      },
    );

    it.runIf(allowed !== "anyone")(
      "gives two users who send one key each their own, also when the gate forgot it",
      async () => {
        const ana = await start();
        const bob = await start(undefined, ana.key);
        const first = [await ana.send(), await bob.send()];

        expect(first.filter(isRefusal)).toEqual([]);
        expect([await ana.sendVia(forgetsKeys), await bob.sendVia(forgetsKeys)]).toEqual(first);
        expect([await ana.made(), await bob.made()]).toEqual([ONE, ONE]);
      },
    );

    it.runIf(hasTenant)(
      "never answers a user with what another one in the tenant made with that key",
      async () => {
        const first = await callAs(someone());
        const second = await callAs(someone(), first);
        const ana = await start(first);
        const bob = await start(second, ana.key);

        await ana.send();

        const answer = await bob.sendVia(forgetsKeys);

        expect(answer).not.toEqual(REUSED);
        // Refused, or something of their own.
        expect((await bob.made()).saved).toBe(isRefusal(answer) ? 1 : 2);
      },
    );

    it.runIf(hasTenant)(
      "refuses the key of one tenant in another, also when the gate forgot it",
      async () => {
        const user = someone();
        const [here, there] = [await callAs(user), await callAs(user)];
        const one = await start(here);
        const two = await start(there, one.key);

        expect(await one.send()).not.toHaveProperty("code");
        expect([await two.send(), await two.sendVia(forgetsKeys)]).toEqual([REUSED, REUSED]);
        expect([await one.made(), (await two.made()).saved]).toEqual([ONE, 0]);
      },
    );
  });
