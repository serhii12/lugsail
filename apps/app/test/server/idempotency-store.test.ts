// The idempotency contract, on both stores: in memory and on real D1. The HTTP tests use the
// store in memory, so the two must behave the same.
import { Effect, type Layer } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { UserId } from "../../src/server/business/auth/principal.ts";
import {
  IDEMPOTENCY_TTL_MS,
  type IdempotencyContract,
  IdempotencyStore,
  type SavedResponse,
} from "../../src/server/business/idempotency/store.ts";
import { d1IdempotencyStore } from "../../src/server/business/idempotency/stores/d1.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/stores/memory.ts";
import { createD1 } from "../support/d1.ts";

let database: Awaited<ReturnType<typeof createD1>>;

beforeAll(async () => {
  database = await createD1();
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

const ana = UserId.make("ana");
const raj = UserId.make("raj");
const KEY = "key-00001";

const CREATED: SavedResponse = {
  status: 201,
  body: '{"ok":true}',
  contentType: "application/json",
  location: "/things/1",
  etag: '"1"',
};

const stores: ReadonlyArray<readonly [string, () => Layer.Layer<IdempotencyStore>]> = [
  ["memory", memoryIdempotencyStore],
  ["D1", () => d1IdempotencyStore(database.db)],
];

describe.each(stores)("idempotency store: %s", (_name, layer) => {
  // Each test starts with no keys.
  const run = async <A>(program: (store: IdempotencyContract) => Effect.Effect<A>): Promise<A> => {
    await database.db.prepare("DELETE FROM idempotency_keys").run();

    return Effect.runPromise(Effect.provide(IdempotencyStore.use(program), layer()));
  };

  it("lets one request claim a key, then replays its saved response", async () => {
    const claims = await run((store) =>
      Effect.gen(function* () {
        const first = yield* store.claim(ana, KEY, "fp-1", 1_000);
        const during = yield* store.claim(ana, KEY, "fp-1", 1_001);

        yield* store.complete(ana, KEY, CREATED);

        const after = yield* store.claim(ana, KEY, "fp-1", 1_002);
        const other = yield* store.claim(ana, KEY, "fp-2", 1_003);

        return [first, during, after, other];
      }),
    );

    expect(claims).toMatchObject([
      { state: "claimed" },
      { state: "in-progress" },
      { state: "replay", response: CREATED },
      { state: "mismatch" },
    ]);
  });

  it("gives a key to one of many requests at once", async () => {
    const claims = await run((store) =>
      Effect.all(
        Array.from({ length: 10 }, () => store.claim(ana, KEY, "fp-1", 1_000)),
        { concurrency: "unbounded" },
      ),
    );

    expect(claims.filter((claim) => claim.state === "claimed")).toHaveLength(1);
  });

  it("keeps keys apart per user", async () => {
    const claim = await run((store) =>
      Effect.andThen(store.claim(ana, KEY, "fp-1", 1_000), store.claim(raj, KEY, "fp-9", 1_000)),
    );

    expect(claim.state).toBe("claimed");
  });

  it("frees a released key and drops keys older than the TTL", async () => {
    const claims = await run((store) =>
      Effect.gen(function* () {
        yield* store.claim(ana, KEY, "fp-1", 5_000);
        yield* store.release(ana, KEY);

        const released = yield* store.claim(ana, KEY, "fp-2", 5_001);

        yield* store.complete(ana, KEY, CREATED);

        const expired = yield* store.claim(ana, KEY, "fp-3", 5_002 + IDEMPOTENCY_TTL_MS);

        return [released.state, expired.state];
      }),
    );

    expect(claims).toEqual(["claimed", "claimed"]);
  });
});
