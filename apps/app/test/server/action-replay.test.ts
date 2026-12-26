import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { action, execute, implement, noInput } from "../../src/server/business/action/action.ts";
import { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { callFrom } from "../support/calls.ts";

const actions = {
  count: action({
    name: "count_cards",
    does: "Count the cards.",
    allowed: ["owner"],
    input: noInput,
    output: Schema.Struct({ cards: Schema.Int }),
    refuses: [],
  }),
};

const ready = implement(actions, { count: () => Effect.die("must not run again") });

// A retry that finds an answer from before the action changed.
const retry = (answer: string) =>
  Effect.runPromiseExit(
    execute(ready.count, callFrom("http", "session", "owner"), {}).pipe(
      Effect.provide(
        Layer.succeed(IdempotencyStore)({
          claim: () => Effect.succeed({ state: "replay", answer }),
          complete: () => Effect.void,
          release: () => Effect.void,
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
