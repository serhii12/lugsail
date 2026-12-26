import { Effect, Exit, Layer, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { action, execute, implement, noInput } from "../../src/server/business/action/action.ts";
import {
  CLAIM_LAPSE_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { callFrom } from "../support/calls.ts";

const Name = Schema.String.check(Schema.isMaxLength(5));

const actions = {
  name: action({
    name: "name_card",
    does: "Name the card.",
    allowed: ["owner"],
    once: true,
    input: noInput,
    output: Schema.Struct({ name: Name }),
    refuses: [],
  }),
  count: action({
    name: "count_cards",
    does: "Count the cards.",
    allowed: ["owner"],
    input: noInput,
    output: Schema.Struct({ cards: Schema.Int }),
    refuses: [],
  }),
};

const runs = { names: 0 };

// What the next run of name_card answers with.
const next = { name: "" };

const ready = implement(actions, {
  count: () => Effect.die("must not run again"),
  name: () =>
    Effect.sync(() => {
      runs.names += 1;

      return { name: next.name };
    }),
});

// A retry that finds an answer from before the action changed.
const retry = (answer: string) =>
  Effect.runPromiseExit(
    execute(ready.count, callFrom("http", "session", "owner"), {}).pipe(
      Effect.provide(
        Layer.succeed(IdempotencyStore)({
          claim: () => Effect.succeed({ state: "replay", answer }),
          complete: () => Effect.void,
          release: () => Effect.void,
          purge: () => Effect.void,
        }),
      ),
    ),
  );

describe("a saved answer", () => {
  it("loses a field that the action no longer has", async () => {
    expect(await retry('{"cards":1,"email":"ana@example.com"}')).toEqual(
      Exit.succeed({ cards: 1 }),
    );
  });

  it("is an error when it no longer fits, and is not shown", async () => {
    const exit = await retry('{"total":1}');

    expect(Exit.isFailure(exit)).toBe(true);
    expect(JSON.stringify(exit)).not.toContain("must not run again");
  });
});

// Refuses to save an answer, as a database does with one that is too large.
const fullStore = Layer.effect(IdempotencyStore)(
  IdempotencyStore.use((store) =>
    Effect.succeed<IdempotencyContract>({
      ...store,
      complete: (...[owner, key, claimId, answer]) =>
        answer.length > 10 ? Effect.die("too large") : store.complete(owner, key, claimId, answer),
    }),
  ),
).pipe(Layer.provide(memoryIdempotencyStore()));

afterEach(() => {
  vi.useRealTimers();
});

describe("an action that ran, but whose answer is lost", () => {
  it.each([
    ["does not fit the schema", "too long", memoryIdempotencyStore()],
    ["cannot be saved", "short", fullStore],
  ])("does not run again when the answer %s", async (_case, name, store) => {
    runs.names = 0;
    next.name = name;

    const send = () =>
      Effect.runPromiseExit(
        execute(ready.name, callFrom("http", "session", "owner"), {}).pipe(Effect.provide(store)),
      );

    vi.useFakeTimers({ toFake: ["Date"], now: 0 });

    const first = await send();

    // Now a retry could take over the key, if nothing said that the action ran.
    vi.setSystemTime(CLAIM_LAPSE_MS);

    expect([first, await send()].map(Exit.isFailure)).toEqual([true, true]);
    expect(runs.names).toBe(1);
  });
});
