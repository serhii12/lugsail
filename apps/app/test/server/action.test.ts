import { Context, Effect, Layer, Schema } from "effect";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import {
  action,
  type Call,
  execute,
  type GateCode,
  implement,
  noInput,
  Refused,
} from "../../src/server/business/action/action.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { callFrom } from "../support/calls.ts";

const Board = Schema.Struct({ name: Schema.String, version: Schema.Int });

const boards = {
  rename: action({
    name: "rename_board",
    does: "Rename the board, unless someone changed it since you read it.",
    allowed: ["owner", "admin"],
    input: Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20)),
      version: Schema.Int,
    }),
    output: Board,
    refuses: ["version-conflict"],
    records: "board.renamed",
  }),
  delete: action({
    name: "delete_board",
    does: "Delete the board for good.",
    allowed: ["owner"],
    confirm: true,
    input: noInput,
    output: Schema.Struct({ deleted: Schema.Boolean }),
    refuses: [],
    records: "board.deleted",
  }),
};

// The change log also keeps the idempotency key, the way a real store would.
class BoardStore extends Context.Service<
  BoardStore,
  {
    readonly version: number;
    readonly write: (change: string) => Effect.Effect<void>;
  }
>()("BoardStore") {}

const ready = implement(boards, {
  rename: (call, input) =>
    BoardStore.use((store) =>
      store.version === input.version
        ? Effect.as(store.write(`rename ${input.name} ${call.idempotencyKey}`), {
            name: input.name,
            version: input.version + 1,
          })
        : Effect.fail(new Refused("version-conflict")),
    ),
  delete: (call) =>
    BoardStore.use((store) =>
      Effect.as(store.write(`delete by ${call.caller.user.userId}`), { deleted: true }),
    ),
});

// Runs against a board at version 1. Returns the answer and every change that was written.
const attempt = <A, Code extends string>(
  program: Effect.Effect<A, Refused<Code>, BoardStore | IdempotencyStore>,
) => {
  const changes: string[] = [];

  const store = Layer.succeed(BoardStore)({
    version: 1,
    write: (change) =>
      Effect.sync(() => {
        changes.push(change);
      }),
  });

  const answer = Effect.runPromise(
    program.pipe(
      Effect.map((output) => ({ output })),
      Effect.catchTag("Refused", ({ code, issues }) => Effect.succeed({ code, issues })),
      Effect.provide(Layer.merge(store, memoryIdempotencyStore())),
    ),
  );

  return answer.then((given) => ({ answer: given, changes }));
};

const rename = (call: Call, input: Schema.Json = { name: "New", version: 1 }) =>
  attempt(execute(ready.rename, call, input));

const remove = (call: Call, input: Schema.Json = {}) => attempt(execute(ready.delete, call, input));

const outcome = ({
  answer,
  changes,
}: Awaited<ReturnType<typeof rename>> | Awaited<ReturnType<typeof remove>>) =>
  "code" in answer ? `${answer.code}, ${changes.length} changes` : `ran, ${changes.length} changes`;

const RAN = "ran, 1 changes";
const FORBIDDEN = "forbidden, 0 changes";
const ASK = "needs-confirmation, 0 changes";

describe("who gets through the gate", () => {
  it.each([
    // door, sign-in, role, rename, delete (which only a person may do)
    ["http", "session", "owner", RAN, RAN],
    ["http", "session", "admin", RAN, FORBIDDEN],
    ["http", "session", "member", FORBIDDEN, FORBIDDEN],
    ["http", "token", "owner", RAN, ASK],
    ["http", "token", "admin", RAN, FORBIDDEN],
    ["http", "token", "member", FORBIDDEN, FORBIDDEN],
    ["mcp", "session", "owner", RAN, ASK],
    ["mcp", "session", "admin", RAN, FORBIDDEN],
    ["mcp", "session", "member", FORBIDDEN, FORBIDDEN],
    ["mcp", "token", "owner", RAN, ASK],
    ["mcp", "token", "admin", RAN, FORBIDDEN],
    ["mcp", "token", "member", FORBIDDEN, FORBIDDEN],
  ] as const)("%s with a %s as %s", async (door, how, role, ...[renamed, deleted]) => {
    const call = callFrom(door, how, role);

    expect({
      renamed: outcome(await rename(call)),
      deleted: outcome(await remove(call)),
    }).toEqual({
      renamed,
      deleted,
    });
  });
});

describe("what the gate does with the input", () => {
  const owner = callFrom("http", "session", "owner");

  it("refuses unknown and bad fields together, and names each one", async () => {
    expect(await rename(owner, { name: "x".repeat(21), version: 1, role: "owner" })).toEqual({
      answer: {
        code: "invalid-input",
        issues: [
          { field: "role", code: "unexpected" },
          { field: "name", code: "too-long", params: { max: 20 } },
        ],
      },
      changes: [],
    });
  });

  it("refuses an unknown field when the action takes no input", async () => {
    expect(await remove(owner, { force: true })).toEqual({
      answer: { code: "invalid-input", issues: [{ field: "force", code: "unexpected" }] },
      changes: [],
    });
  });

  it.each([[[]], ["text"], [null]])("refuses %j where an object belongs", async (input) => {
    expect(outcome(await remove(owner, input))).toBe("invalid-input, 0 changes");
  });

  it("checks the input before the role", async () => {
    expect(outcome(await rename(callFrom("http", "session", "member"), {}))).toBe(
      "invalid-input, 0 changes",
    );
  });
});

describe("deep input", () => {
  const deep: Schema.Json = JSON.parse(`${'{"child":'.repeat(20_000)}null${"}".repeat(20_000)}`);

  it.each([
    ["as the whole input", deep],
    ["in a known field", { name: deep, version: 1 }],
    ["in an unknown field", { name: "New", version: 1, more: deep }],
  ])("is refused, not a crash, %s", async (_case, input) => {
    expect(outcome(await rename(callFrom("http", "session", "owner"), input))).toBe(
      "invalid-input, 0 changes",
    );
  });
});

const nest = (levels: number): Schema.Json =>
  JSON.parse(`${"[".repeat(levels)}${"]".repeat(levels)}`);

const issuesOf = async (input: Schema.Json) => {
  const { answer } = await remove(callFrom("http", "session", "owner"), input);

  return "code" in answer ? answer.issues : [];
};

describe("the depth of an input", () => {
  it("is at most 32 levels, whatever the schema says", async () => {
    const tooDeep = [{ field: "", code: "invalid" }];

    expect(await issuesOf({ more: nest(31) })).toEqual([{ field: "more", code: "unexpected" }]);
    expect(await issuesOf({ more: nest(32) })).toEqual(tooDeep);
    expect(await issuesOf({ more: nest(100_000) })).toEqual(tooDeep);
  });
});

// Half of a pair is no text, and a store fails on it or saves what nobody can read.
describe("half of a character pair", () => {
  it.each<[string, Schema.Json, string]>([
    ["in a field", { name: "a\u{D800}", version: 1 }, "name"],
    ["in a field that no action has", { more: { list: ["a", "\u{DC00}b"] } }, "more.list.1"],
    ["in the name of a field, which the answer does not repeat", { "\u{D800}": 1 }, ""],
    ["in the name of a deep field", { more: [{ "a\u{D800}": 1 }] }, "more.0"],
  ])("is refused %s", async (_case, input, field) => {
    expect(await rename(callFrom("http", "session", "owner"), input)).toEqual({
      answer: { code: "invalid-input", issues: [{ field, code: "invalid" }] },
      changes: [],
    });
  });

  it("is not what a whole pair is", async () => {
    expect(
      outcome(await rename(callFrom("http", "session", "owner"), { name: "🦊", version: 1 })),
    ).toBe(RAN);
  });
});

describe("what the run function gets and gives", () => {
  it("gets the decoded input and the idempotency key, and its output comes back", async () => {
    expect(await rename(callFrom("mcp", "token", "admin"))).toEqual({
      answer: { output: { name: "New", version: 2 } },
      changes: ["rename New key-12345"],
    });
  });

  it("can refuse with a code that the action declares", async () => {
    expect(
      await rename(callFrom("http", "session", "owner"), { name: "Late", version: 0 }),
    ).toEqual({
      answer: { code: "version-conflict", issues: [] },
      changes: [],
    });
  });
});

describe("what does not compile", () => {
  const { rename: declared } = boards;
  const only = { rename: declared };

  it("a missing run function, which start-up catches too", async () => {
    // @ts-expect-error `rename` has no run function.
    expect(() => implement(only, {})).toThrow("rename_board has no run function");
  });

  it("a run function with the wrong output", async () => {
    const wrong = { rename: () => Effect.succeed({ name: "New" }) };

    // @ts-expect-error The output has no version.
    expect(implement(only, wrong)).toHaveProperty("rename");
  });

  it("a refusal that the action does not declare", async () => {
    type Fails<Code extends string> = () => Effect.Effect<never, Refused<Code>>;

    type Rename<Code extends string> = (
      actions: Pick<typeof boards, "rename">,
      runs: { rename: Fails<Code> },
    ) => object;

    type Delete<Code extends string> = (
      actions: Pick<typeof boards, "delete">,
      runs: { delete: Fails<Code> },
    ) => object;

    expectTypeOf(implement).toExtend<Rename<"version-conflict">>();
    expectTypeOf(implement).not.toExtend<Rename<"not-found">>();
    expectTypeOf(implement).toExtend<Delete<never>>();
    expectTypeOf(implement).not.toExtend<Delete<"not-found">>();
  });

  it("a property that no action has", async () => {
    const { rename: board } = boards;

    // @ts-expect-error The property is `refuses`.
    expect(action({ ...board, name: "rename_it", refuse: ["not-found"] })).toHaveProperty("name");
  });

  it("a yes that a door makes up from client input", async () => {
    // @ts-expect-error Nothing can approve for a person.
    const forged: Call = { ...callFrom("mcp", "token", "owner"), approval: true };

    expect(outcome(await remove(forged))).toBe(ASK);
  });

  it("carries the declared codes, the gate's codes and the services to the caller", async () => {
    expectTypeOf(execute(ready.rename, callFrom("http", "session", "owner"), {})).toEqualTypeOf<
      Effect.Effect<
        typeof Board.Type,
        Refused<"version-conflict" | GateCode>,
        BoardStore | IdempotencyStore
      >
    >();
  });
});
