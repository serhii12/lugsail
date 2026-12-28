import { Effect, Schema } from "effect";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import {
  action,
  type Call,
  execute,
  implement,
  type Membership,
  noInput,
  type User,
} from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { AGENT, publicCall, TENANT, userCalled } from "../support/calls.ts";
import { userNamed } from "../support/people.ts";

const says = {
  input: noInput,
  output: Schema.Struct({ caller: Schema.String }),
  refuses: [],
} as const;

const actions = {
  look: action({ ...says, name: "look_around", does: "Look.", allowed: "anyone" }),
  list: action({ ...says, name: "list_mine", does: "List mine.", allowed: "signed-in" }),
  edit: action({ ...says, name: "edit_page", does: "Edit it.", allowed: ["owner", "admin"] }),
  drop: action({
    ...says,
    name: "drop_page",
    does: "Drop it.",
    allowed: ["owner"],
    confirm: true,
  }),
};

// Each answers with everything it was told about its caller.
const ready = implement(actions, {
  look: ({ caller }) => Effect.succeed({ caller: JSON.stringify(caller) }),
  list: ({ caller }) => Effect.succeed({ caller: JSON.stringify(caller) }),
  edit: ({ caller }) => Effect.succeed({ caller: JSON.stringify(caller) }),
  drop: ({ caller }) => Effect.succeed({ caller: JSON.stringify(caller) }),
});

type Which = keyof typeof ready;

// Calls each action by its own name, because a union of actions has no one type.
const executeOf = (which: Which, call: Call, input: Schema.Json) =>
  ({
    look: () => execute(ready.look, call, input),
    list: () => execute(ready.list, call, input),
    edit: () => execute(ready.edit, call, input),
    drop: () => execute(ready.drop, call, input),
  })[which]();

const run = (which: Which, call: Call, input: Schema.Json = {}) =>
  Effect.runPromise(
    executeOf(which, call, input).pipe(
      Effect.map(({ caller }) => ({ caller: JSON.parse(caller) })),
      Effect.catchTag("Refused", ({ code, denied }) => Effect.succeed({ code, denied })),
      Effect.provide(memoryIdempotencyStore()),
    ),
  );

const DOORS = ["http", "mcp"] as const;

const member = (role: Membership["role"]): Membership => ({ tenantId: TENANT, role });

const CALLERS = {
  "nobody signed in": { user: null, membership: null },
  "a place in the tenant but no user": { user: null, membership: member("owner") },
  "a session outside the tenant": { user: userCalled("ana"), membership: null },
  "a token outside the tenant": { user: userCalled("ana", "token"), membership: null },
  "a token that may do nothing, as owner": {
    user: { ...userCalled("ana"), agent: { ...AGENT, may: "nothing" } },
    membership: member("owner"),
  },
  "a token with no client, as owner": {
    user: { ...userCalled("ana"), agent: { ...AGENT, clientId: null } },
    membership: member("owner"),
  },
  "a session as owner": { user: userCalled("ana"), membership: member("owner") },
  "a token as owner": { user: userCalled("ana", "token"), membership: member("owner") },
  "a session as member": { user: userCalled("ana"), membership: member("member") },
} as const;

const NO = "unauthenticated";
const OUT = "not-found";
const ROLE = "forbidden";
const ASK = "needs-confirmation";
const SCOPE = "insufficient-scope";
const CLIENT = "client-required";

const EXPECTED = {
  //                                    look   list   edit  drop
  "nobody signed in": ["ran", NO, NO, NO],
  "a place in the tenant but no user": ["ran", NO, NO, NO],
  "a session outside the tenant": ["ran", "ran", OUT, OUT],
  "a token outside the tenant": ["ran", "ran", OUT, OUT],
  "a token that may do nothing, as owner": ["ran", SCOPE, SCOPE, SCOPE],
  "a token with no client, as owner": ["ran", CLIENT, CLIENT, CLIENT],
  "a session as owner": ["ran", "ran", "ran", "ran at http only"],
  "a token as owner": ["ran", "ran", "ran", ASK],
  "a session as member": ["ran", "ran", ROLE, ROLE],
} as const satisfies Record<keyof typeof CALLERS, ReadonlyArray<string>>;

const cases = DOORS.flatMap((door) =>
  (["look", "list", "edit", "drop"] as const).flatMap((which, column) =>
    Object.entries(CALLERS).map(([who, caller]) => {
      const answer = Object.entries(EXPECTED).find(([name]) => name === who)?.[1][column];
      const atThisDoor = door === "http" ? "ran" : ASK;

      return {
        door,
        which,
        who,
        caller: { door, ...caller },
        expected: answer === "ran at http only" ? atThisDoor : answer,
      };
    }),
  ),
);

describe("who runs what, at every door", () => {
  it.each(cases)("$door, $which, $who: $expected", async ({ which, caller, expected }) => {
    const answer = await run(which, { ...publicCall(), caller });

    expect("code" in answer ? answer.code : "ran").toBe(expected);
  });
});

describe("what a run function learns", () => {
  const signedIn = { ...CALLERS["a session as owner"], door: "http" } as const;
  const call: Call = { ...publicCall(), caller: signedIn };

  it("is only the door in a public action, also when someone is signed in", async () => {
    expect(await run("look", call)).toEqual({ caller: { door: "http" } });
  });

  it("is the user and no tenant in a signed-in action", async () => {
    expect(await run("list", call)).toEqual({
      caller: { door: "http", user: { userId: userNamed("ana"), agent: null } },
    });
  });

  it("is the user and the membership in an action with roles", async () => {
    expect(await run("edit", call)).toEqual({ caller: signedIn });
  });

  it("is in the types too, with nothing that may be null", () => {
    const { look, list, edit } = actions;
    const nothing = Effect.succeed({ caller: "" });

    const typed = implement(
      { look, list, edit },
      {
        look: ({ caller }) => {
          expectTypeOf<keyof typeof caller>().toEqualTypeOf<"door">();

          return nothing;
        },
        list: ({ caller }) => {
          expectTypeOf<keyof typeof caller>().toEqualTypeOf<"door" | "user">();
          expectTypeOf(caller.user).toEqualTypeOf<User>();

          return nothing;
        },
        edit: ({ caller }) => {
          expectTypeOf(caller.user).toEqualTypeOf<User>();
          expectTypeOf(caller.membership).toEqualTypeOf<Membership>();

          return nothing;
        },
      },
    );

    expect(Object.keys(typed)).toEqual(["look", "list", "edit"]);
  });
});

describe("a caller from outside", () => {
  it("gets the same answer for a good and a bad input, so it learns nothing about either", async () => {
    const outside: Call = {
      ...publicCall(),
      caller: { door: "http", ...CALLERS["a session outside the tenant"] },
    };

    expect(await run("edit", outside, { wrong: true })).toEqual({ code: OUT, denied: true });
    expect(await run("edit", outside)).toEqual({ code: OUT, denied: true });
  });
});
