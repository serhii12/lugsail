import { Context, Effect, Layer, Schema } from "effect";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import {
  action,
  type Call,
  type Door,
  execute,
  implement,
  noInput,
  Refused,
  type Role,
  type SignIn,
} from "../../src/server/business/action/action.ts";
import { UserId } from "../../src/server/business/auth/auth.ts";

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
      Effect.as(store.write(`delete by ${call.caller.userId}`), { deleted: true }),
    ),
});

const callFrom = (door: Door, signedInWith: SignIn, role: Role): Call => ({
  caller: { userId: UserId.make("ana"), tenantId: "t1", role, door, signedInWith },
  approval: null,
  idempotencyKey: "key-12345",
});

// Runs against a board at version 1. Returns the answer and every change that was written.
const attempt = <A, Code extends string>(program: Effect.Effect<A, Refused<Code>, BoardStore>) => {
  const changes: string[] = [];

  const store = Layer.succeed(BoardStore)({
    version: 1,
    write: (change) =>
      Effect.sync(() => {
        changes.push(change);
      }),
  });

  const answer = Effect.runSync(
    program.pipe(
      Effect.map((output) => ({ output })),
      Effect.catchTag("Refused", ({ code, issues }) => Effect.succeed({ code, issues })),
      Effect.provide(store),
    ),
  );

  return { answer, changes };
};

const rename = (call: Call, input: Schema.Json = { name: "New", version: 1 }) =>
  attempt(execute(ready.rename, call, input));

const remove = (call: Call, input: Schema.Json = {}) => attempt(execute(ready.delete, call, input));

const outcome = ({ answer, changes }: ReturnType<typeof rename> | ReturnType<typeof remove>) =>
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
    ["cli", "session", "owner", RAN, ASK],
    ["cli", "session", "admin", RAN, FORBIDDEN],
    ["cli", "session", "member", FORBIDDEN, FORBIDDEN],
    ["cli", "token", "owner", RAN, ASK],
    ["cli", "token", "admin", RAN, FORBIDDEN],
    ["cli", "token", "member", FORBIDDEN, FORBIDDEN],
  ] as const)("%s with a %s as %s", (door, signedInWith, role, ...[renamed, deleted]) => {
    const call = callFrom(door, signedInWith, role);

    expect({ renamed: outcome(rename(call)), deleted: outcome(remove(call)) }).toEqual({
      renamed,
      deleted,
    });
  });
});

describe("what the gate does with the input", () => {
  const owner = callFrom("http", "session", "owner");

  it("refuses unknown and bad fields together, and names each one", () => {
    expect(rename(owner, { name: "x".repeat(21), version: 1, role: "owner" })).toEqual({
      answer: {
        code: "invalid-input",
        issues: [
          { field: "role", message: "Expected no excess property" },
          { field: "name", message: "Expected a value with a length of at most 20" },
        ],
      },
      changes: [],
    });
  });

  it("refuses an unknown field when the action takes no input", () => {
    expect(remove(owner, { force: true })).toEqual({
      answer: { code: "invalid-input", issues: [{ field: "force", message: "Expected never" }] },
      changes: [],
    });
  });

  it.each([[[]], ["text"], [null]])("refuses %j where an object belongs", (input) => {
    expect(outcome(remove(owner, input))).toBe("invalid-input, 0 changes");
  });

  it("checks the input before the role", () => {
    expect(outcome(rename(callFrom("http", "session", "member"), {}))).toBe(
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
  ])("is refused, not a crash, %s", (_case, input) => {
    expect(outcome(rename(callFrom("http", "session", "owner"), input))).toBe(
      "invalid-input, 0 changes",
    );
  });
});

const nest = (levels: number): Schema.Json =>
  JSON.parse(`${"[".repeat(levels)}${"]".repeat(levels)}`);

const issuesOf = (input: Schema.Json) => {
  const { answer } = remove(callFrom("http", "session", "owner"), input);

  return "code" in answer ? answer.issues : [];
};

describe("the depth of an input", () => {
  it("is at most 32 levels, whatever the schema says", () => {
    const tooDeep = [{ field: "", message: "Nested deeper than 32 levels" }];

    expect(issuesOf({ more: nest(31) })).toEqual([{ field: "more", message: "Expected never" }]);
    expect(issuesOf({ more: nest(32) })).toEqual(tooDeep);
    expect(issuesOf({ more: nest(100_000) })).toEqual(tooDeep);
  });
});

describe("what the run function gets and gives", () => {
  it("gets the decoded input and the idempotency key, and its output comes back", () => {
    expect(rename(callFrom("mcp", "token", "admin"))).toEqual({
      answer: { output: { name: "New", version: 2 } },
      changes: ["rename New key-12345"],
    });
  });

  it("can refuse with a code that the action declares", () => {
    expect(rename(callFrom("http", "session", "owner"), { name: "Late", version: 0 })).toEqual({
      answer: { code: "version-conflict", issues: [] },
      changes: [],
    });
  });
});

describe("what does not compile", () => {
  const { rename: declared } = boards;
  const only = { rename: declared };

  it("a missing run function, which start-up catches too", () => {
    // @ts-expect-error `rename` has no run function.
    expect(() => implement(only, {})).toThrow("rename_board has no run function");
  });

  it("a run function with the wrong output", () => {
    const wrong = { rename: () => Effect.succeed({ name: "New" }) };

    // @ts-expect-error The output has no version.
    expect(implement(only, wrong)).toHaveProperty("rename");
  });

  it("a refusal that the action does not declare", () => {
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

  it("a property that no action has", () => {
    // @ts-expect-error The property is `refuses`.
    expect(action({ ...boards.rename, refuse: ["not-found"] })).toHaveProperty("name");
  });

  it("a yes that a door makes up from client input", () => {
    // @ts-expect-error Only the server can make an approval.
    const forged: Call = { ...callFrom("mcp", "token", "owner"), approval: true };

    expect(outcome(remove(forged))).toBe(ASK);
  });

  it("carries the declared codes, the gate's codes and the services to the caller", () => {
    expectTypeOf(execute(ready.rename, callFrom("http", "session", "owner"), {})).toEqualTypeOf<
      Effect.Effect<
        typeof Board.Type,
        Refused<"version-conflict" | "invalid-input" | "forbidden" | "needs-confirmation">,
        BoardStore
      >
    >();
  });
});
