import { Cause, Context, Effect, Layer, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  action,
  type Call,
  execute,
  implement,
  noInput,
  Refused,
  type Role,
} from "../../src/server/business/action/action.ts";
import {
  CLAIM_LAPSE_MS,
  type IdempotencyContract,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { newPublicId, PublicId, TenantId, UserId } from "../../src/server/foundation/ids.ts";
import { publicCall, TENANT, userCalled } from "../support/calls.ts";

const Text = Schema.String.check(Schema.isMaxLength(20));
const Made = Schema.Struct({ id: PublicId, text: Text });

const actions = {
  make: action({
    name: "make_result",
    does: "Make a result.",
    allowed: "anyone",
    once: true,
    costs: true,
    input: Schema.Struct({
      text: Text,
      day: Schema.optionalKey(Text.pipe(Schema.decodeTo(Schema.DateFromString))),
    }),
    output: Made,
    refuses: ["sold-out"],
  }),
  add: action({
    name: "add_card",
    does: "Add a card.",
    allowed: ["owner"],
    input: Schema.Struct({ text: Text, size: Schema.optionalKey(Schema.Int) }),
    output: Schema.Struct({ text: Text, run: Schema.Int }),
    refuses: ["full"],
  }),
  copy: action({
    name: "copy_card",
    does: "Copy a card.",
    allowed: ["owner"],
    input: Schema.Struct({ text: Text, size: Schema.optionalKey(Schema.Int) }),
    output: Schema.Struct({ text: Text, run: Schema.Int }),
    refuses: [],
  }),
  mine: action({
    name: "make_mine",
    does: "Make one of mine.",
    allowed: "signed-in",
    input: noInput,
    output: Schema.Struct({ run: Schema.Int }),
    refuses: [],
  }),
};

// What each test decides about a run. `count` is how many runs started.
class Runs extends Context.Service<
  Runs,
  {
    count: number;
    readonly during: (run: number) => Effect.Effect<void, Refused<"full">>;
  }
>()("Runs") {}

const counted = Runs.use((runs) => {
  runs.count += 1;

  return Effect.as(runs.during(runs.count), runs.count);
});

const ready = implement(actions, {
  make: (_call, { text }) =>
    Effect.map(Effect.orDie(counted), () => ({ id: newPublicId(), text, secret: "row" })),
  add: (_call, { text }) => Effect.map(counted, (run) => ({ text, run })),
  copy: (_call, { text }) => Effect.map(Effect.orDie(counted), (run) => ({ text, run })),
  mine: () => Effect.map(Effect.orDie(counted), (run) => ({ run })),
});

const setup = (
  during: (run: number) => Effect.Effect<void, Refused<"full">> = () => Effect.void,
) => {
  const runs = { count: 0, during };
  const claims = { count: 0 };

  const countingStore = Layer.effect(IdempotencyStore)(
    IdempotencyStore.use((store) =>
      Effect.succeed<IdempotencyContract>({
        ...store,
        claim: (...claim) => {
          claims.count += 1;

          return store.claim(...claim);
        },
      }),
    ),
  ).pipe(Layer.provide(memoryIdempotencyStore()));

  const services = Layer.merge(Layer.succeed(Runs)(runs), countingStore);

  const send = <A, Code extends string>(
    program: Effect.Effect<A, Refused<Code>, Runs | IdempotencyStore>,
  ) =>
    Effect.runPromise(
      program.pipe(
        Effect.catchTag("Refused", ({ code }) => Effect.succeed({ code })),
        Effect.provide(services),
      ),
    );

  return { claims, runs, send };
};

const KEY = crypto.randomUUID();
const OTHER_KEY = crypto.randomUUID();

const withKey = (idempotencyKey: string | null, call: Call = publicCall()): Call => ({
  ...call,
  idempotencyKey,
});

const owner = (name = "ana", tenantId = TENANT, role: Role = "owner"): Call =>
  withKey("key-12345", {
    ...publicCall(),
    caller: { door: "http", user: userCalled(name), membership: { tenantId, role } },
  });

afterEach(() => {
  vi.useRealTimers();
});

const make = (call: Call, text = "a") => execute(ready.make, call, { text });

describe("a public action with a key", () => {
  it.each([
    ["version 4", OTHER_KEY],
    ["version 7", `${KEY.slice(0, 14)}7${KEY.slice(15)}`],
  ])("may be a UUID of %s", async (_case, key) => {
    const { runs, send } = setup();

    await send(make(withKey(key)));
    expect(runs.count).toBe(1);
  });

  it("runs once for two calls with one key, and gives both the same answer", async () => {
    const { runs, send } = setup();
    const first = await send(make(withKey(KEY)));

    expect(await send(make(withKey(KEY)))).toEqual(first);
    expect(runs.count).toBe(1);
  });

  it("gives two people with different keys their own answers", async () => {
    const { send } = setup();
    const first = await send(make(withKey(KEY)));
    const second = await send(make(withKey(OTHER_KEY)));

    expect(first).toEqual({ id: expect.any(String), text: "a" });
    expect(second).toEqual({ id: expect.any(String), text: "a" });
    expect(second).not.toEqual(first);
  });

  it("never mixes its keys with those of a user, also one whose ID is the key", async () => {
    const { runs, send } = setup();
    const membership = { tenantId: TENANT, role: "owner" } as const;

    await Promise.all(
      [KEY, OTHER_KEY].map((id) => {
        const user = { userId: UserId.make(id), signedInWith: "session" } as const;

        return send(
          execute(ready.mine, { ...withKey(KEY), caller: { door: "http", user, membership } }, {}),
        );
      }),
    );

    expect(await send(make(withKey(KEY)))).toHaveProperty("id");
    expect(runs.count).toBe(3);
  });

  it("uses the public keys also when someone is signed in", async () => {
    const { runs, send } = setup();
    const first = await send(make(withKey(KEY)));

    expect(await send(make({ ...owner(), idempotencyKey: KEY }))).toEqual(first);
    expect(runs.count).toBe(1);
  });

  it.each([
    ["no key", null],
    ["a word", "order-1234567890"],
    // The store tells the two apart, so both would run the action.
    ["a UUID in capital letters", KEY.toUpperCase()],
    ["a UUID with no dashes", KEY.replaceAll("-", "")],
    ["a UUID of another version", `${KEY.slice(0, 14)}1${KEY.slice(15)}`],
    ["a UUID with something after it", `${KEY}0`],
  ])("refuses %s and runs nothing", async (_case, key) => {
    const { runs, send } = setup();

    expect(await send(make(withKey(key)))).toEqual({ code: "idempotency-key-required" });
    expect(runs.count).toBe(0);
  });
});

describe("a key of a signed-in user", () => {
  const add = (call: Call, input: Schema.Json = { text: "a" }) => execute(ready.add, call, input);

  it("may be a UUID, and is not needed when a second run does no harm", async () => {
    const { runs, send } = setup();

    await send(add({ ...owner(), idempotencyKey: crypto.randomUUID() }));
    await send(add(withKey(null, owner())));
    await send(add(withKey(null, owner())));

    expect(runs.count).toBe(3);
  });

  it.each(["short", "has a space in it", "a".repeat(256)])("may not be %j", async (key) => {
    const { runs, send } = setup();

    expect(await send(add(withKey(key, owner())))).toEqual({ code: "idempotency-key-required" });
    expect(runs.count).toBe(0);
  });

  it("belongs to that user alone", async () => {
    const { send } = setup();

    expect(await send(add(owner("ana")))).toEqual({ text: "a", run: 1 });
    expect(await send(add(owner("raj")))).toEqual({ text: "a", run: 2 });
  });

  it("is the same call when the fields come in another order", async () => {
    const { runs, send } = setup();

    await send(add(owner(), { text: "a", size: 1 }));

    expect(await send(add(owner(), { size: 1, text: "a" }))).toEqual({ text: "a", run: 1 });
    expect(runs.count).toBe(1);
  });

  const other = TenantId.make("0b6b3c1e-1f7e-4a55-8a53-1d6f3b1c2e4f");

  it.each([
    ["another input", add(owner(), { text: "b" })],
    ["another tenant", add(owner("ana", other))],
    ["another action", execute(ready.copy, owner(), { text: "a" })],
  ])("cannot be used again for %s", async (_case, second) => {
    const { runs, send } = setup();

    await send(add(owner()));

    expect(await send(second)).toEqual({ code: "idempotency-key-reused" });
    expect(runs.count).toBe(1);
  });

  it("is not taken by a refused call", async () => {
    const { claims, send } = setup();

    expect(await send(add(owner("ana", TENANT, "member")))).toEqual({ code: "forbidden" });
    expect(await send(add(owner(), { text: 1 }))).toEqual({ code: "invalid-input" });
    expect(claims.count).toBe(0);
    expect(await send(add(owner(), { text: "b" }))).toEqual({ text: "b", run: 1 });
  });

  it("is free again after the action refuses, and taken after it breaks", async () => {
    const { runs, send } = setup((run) =>
      run === 1 ? Effect.fail(new Refused("full")) : Effect.die("broken"),
    );

    expect(await send(add(owner()))).toEqual({ code: "full" });
    await expect(send(add(owner()))).rejects.toThrow("broken");
    expect(await send(add(owner()))).toEqual({ code: "idempotency-key-in-use" });
    expect(runs.count).toBe(2);
  });

  it("stays taken after a failure that gives no reason", async () => {
    const { runs, send } = setup(() => Effect.failCause(Cause.empty));

    await expect(send(add(owner()))).rejects.toThrow("Empty cause");
    expect(await send(add(owner()))).toEqual({ code: "idempotency-key-in-use" });
    expect(runs.count).toBe(1);
  });

  it("is in use while the first call runs", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();

    const { send } = setup(() => {
      entered.resolve();

      return Effect.promise(() => gate.promise);
    });

    const first = send(add(owner()));

    await entered.promise;
    expect(await send(add(owner()))).toEqual({ code: "idempotency-key-in-use" });

    gate.resolve();
    expect(await first).toEqual({ text: "a", run: 1 });
  });

  it("can be taken over after 30 seconds, and the late first answer is dropped", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });

    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();

    const { runs, send } = setup((run) => {
      entered.resolve();

      return run === 1 ? Effect.promise(() => gate.promise) : Effect.void;
    });

    const first = send(add(owner()));

    await entered.promise;
    vi.setSystemTime(CLAIM_LAPSE_MS);
    expect(await send(add(owner()))).toEqual({ text: "a", run: 2 });

    gate.resolve();
    await first;
    expect(await send(add(owner()))).toEqual({ text: "a", run: 2 });
    expect(runs.count).toBe(2);
  });
});

const asked = (passes: boolean) => {
  const calls = { count: 0 };

  const passesBotCheck = Effect.sync(() => {
    calls.count += 1;

    return passes;
  });

  return { calls, passesBotCheck };
};

describe("the check against bots", () => {
  it("stops a public action that costs money, and frees the key", async () => {
    const { runs, send } = setup();

    const [bot, person] = [asked(false), asked(true)].map(({ passesBotCheck }) =>
      make({ ...withKey(KEY), passesBotCheck }),
    );

    expect(await send(bot!)).toEqual({ code: "bot-check-failed" });
    expect(runs.count).toBe(0);
    expect(await send(person!)).toHaveProperty("id");
  });

  it("is not asked for a bad input, a retry or an action with an account", async () => {
    const { calls, passesBotCheck } = asked(true);
    const { send } = setup();
    const call = { ...withKey(KEY), passesBotCheck };

    await send(execute(ready.make, call, { text: 1 }));
    expect(calls.count).toBe(0);

    await send(execute(ready.make, call, { text: "a" }));
    await send(execute(ready.make, call, { text: "a" }));
    expect(calls.count).toBe(1);

    await send(execute(ready.add, { ...owner(), passesBotCheck }, { text: "a" }));
    expect(calls.count).toBe(1);
  });
});
