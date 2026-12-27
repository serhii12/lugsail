import { Effect, type Layer } from "effect";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { UserId } from "../../src/server/business/auth/auth.ts";
import {
  type Claim,
  IDEMPOTENCY_TTL_MS,
  type IdempotencyContract,
  IdempotencyStore,
  NO_OWNER,
} from "../../src/server/business/idempotency/idempotency.ts";

const KEY = "key-00001";

const CREATED = '{"ok":true}';

// The ID of a claim that must succeed.
const claimed = (claim: Effect.Effect<Claim>): Effect.Effect<string> =>
  Effect.flatMap(claim, (result) =>
    result.state === "claimed"
      ? Effect.succeed(result.claimId)
      : Effect.die(new Error(`Expected a claim, got ${result.state}`)),
  );

const runWith =
  (services: () => Layer.Layer<IdempotencyStore>) =>
  <A>(program: (store: IdempotencyContract) => Effect.Effect<A>): Promise<A> =>
    Effect.runPromise(Effect.provide(IdempotencyStore.use(program), services()));

// Every adapter runs these same tests. `services` is read late, because a real database is
// opened in beforeAll.
export const idempotencyStoreContract = (services: () => Layer.Layer<IdempotencyStore>) =>
  describe("idempotency store", () => {
    let [ana, raj] = [UserId.make("ana"), UserId.make("raj")];

    // New users for each test, so the tests share a database but no keys.
    beforeEach(() => {
      [ana, raj] = [UserId.make(crypto.randomUUID()), UserId.make(crypto.randomUUID())];
    });

    const run = runWith(services);

    it("lets one request claim a key, then replays its saved response", async () => {
      const claims = await run((store) =>
        Effect.gen(function* () {
          const first = yield* claimed(store.claim(ana, KEY, "fp-1", 1_000));
          const during = yield* store.claim(ana, KEY, "fp-1", 1_001);

          yield* store.complete(ana, KEY, first, CREATED);

          const after = yield* store.claim(ana, KEY, "fp-1", 1_002);
          const other = yield* store.claim(ana, KEY, "fp-2", 1_003);

          return [during, after, other];
        }),
      );

      expect(claims).toEqual([
        { state: "in-progress", lapsesAt: 31_000 },
        { state: "replay", answer: CREATED },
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

    it("makes a new claim each time the same effect runs", async () => {
      const states = await run((store) => {
        // Built once, run twice, as Effect.retry does.
        const claim = store.claim(ana, KEY, "fp-1", 1_000);

        return Effect.all([claim, claim]);
      });

      expect(states.map((claim) => claim.state)).toEqual(["claimed", "in-progress"]);
    });

    it("keeps keys apart per user", async () => {
      const claim = await run((store) =>
        Effect.andThen(store.claim(ana, KEY, "fp-1", 1_000), store.claim(raj, KEY, "fp-9", 1_000)),
      );

      expect(claim.state).toBe("claimed");
    });

    it("keeps a key with no owner apart from every user, and finds it again", async () => {
      const key = crypto.randomUUID();

      const claims = await run((store) =>
        Effect.gen(function* () {
          yield* store.claim(ana, key, "fp-1", 1_000);

          const first = yield* claimed(store.claim(NO_OWNER, key, "fp-2", 1_001));

          yield* store.complete(NO_OWNER, key, first, CREATED);

          return [
            yield* store.claim(NO_OWNER, key, "fp-2", 1_002),
            yield* store.claim(ana, key, "fp-1", 1_003),
          ];
        }),
      );

      expect(claims).toEqual([
        { state: "replay", answer: CREATED },
        { state: "in-progress", lapsesAt: 31_000 },
      ]);
    });

    it("frees a released key and drops keys older than the TTL", async () => {
      const claims = await run((store) =>
        Effect.gen(function* () {
          const first = yield* claimed(store.claim(ana, KEY, "fp-1", 5_000));

          yield* store.release(ana, KEY, first);

          const second = yield* claimed(store.claim(ana, KEY, "fp-2", 5_001));

          yield* store.complete(ana, KEY, second, CREATED);

          const expired = yield* store.claim(ana, KEY, "fp-3", 5_002 + IDEMPOTENCY_TTL_MS);

          return expired.state;
        }),
      );

      expect(claims).toBe("claimed");
    });

    it("keeps an unanswered claim for 30 seconds, then lets the same request take it over", async () => {
      const states = await run((store) =>
        Effect.gen(function* () {
          yield* store.claim(ana, KEY, "fp-1", 1_000);

          const early = yield* store.claim(ana, KEY, "fp-1", 30_999);
          const different = yield* store.claim(ana, KEY, "fp-2", 31_000);
          const lapsed = yield* store.claim(ana, KEY, "fp-1", 31_000);
          const again = yield* store.claim(ana, KEY, "fp-1", 31_001);

          return [early.state, different.state, lapsed.state, again.state];
        }),
      );

      expect(states).toEqual(["in-progress", "mismatch", "claimed", "in-progress"]);
    });

    it("never lapses a saved answer", async () => {
      const claim = await run((store) =>
        Effect.gen(function* () {
          const first = yield* claimed(store.claim(ana, KEY, "fp-1", 1_000));

          yield* store.complete(ana, KEY, first, CREATED);

          return yield* store.claim(ana, KEY, "fp-1", 1_000 + 60 * 60 * 1_000);
        }),
      );

      expect(claim).toEqual({ state: "replay", answer: CREATED });
    });

    it("ignores a late finisher whose claim was taken over", async () => {
      const claims = await run((store) =>
        Effect.gen(function* () {
          const late = yield* claimed(store.claim(ana, KEY, "fp-1", 1_000));
          const current = yield* claimed(store.claim(ana, KEY, "fp-1", 40_000));

          // Neither its answer nor its failure touches the newer claim.
          yield* store.complete(ana, KEY, late, '"late"');
          yield* store.release(ana, KEY, late);

          const during = yield* store.claim(ana, KEY, "fp-1", 40_001);

          yield* store.complete(ana, KEY, current, CREATED);
          yield* store.complete(ana, KEY, late, '"late"');
          yield* store.release(ana, KEY, late);

          return [during, yield* store.claim(ana, KEY, "fp-1", 40_002)];
        }),
      );

      expect(claims).toEqual([
        { state: "in-progress", lapsesAt: 70_000 },
        { state: "replay", answer: CREATED },
      ]);
    });

    it("purges keys older than the TTL, and keeps the others", async () => {
      const claims = await run((store) =>
        Effect.gen(function* () {
          const [old, young] = [
            yield* claimed(store.claim(ana, KEY, "fp-1", 1_000)),
            yield* claimed(store.claim(raj, KEY, "fp-1", 1_001)),
          ];

          yield* store.complete(ana, KEY, old, CREATED);
          yield* store.complete(raj, KEY, young, CREATED);
          yield* store.purge(1_001 + IDEMPOTENCY_TTL_MS);

          // With an earlier time, so that the claim itself removes nothing.
          return [
            yield* store.claim(ana, KEY, "fp-1", 1_002),
            yield* store.claim(raj, KEY, "fp-1", 1_002),
          ];
        }),
      );

      expect(claims.map(({ state }) => state)).toEqual(["claimed", "replay"]);
    });
  });
