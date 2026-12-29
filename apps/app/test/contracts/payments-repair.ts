import { Effect, Layer, Option } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { findFailedJob, runJobAgain } from "../../src/server/business/jobs/operator.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import type { OrderStore } from "../../src/server/business/orders/store.ts";
import type { PublicId } from "../../src/server/foundation/ids.ts";
import { captureEvents } from "../support/logs.ts";
import { ownTimes } from "../support/own-time.ts";
import type { openPurchases } from "../support/purchases.ts";
import type { ShopParts } from "../support/shop.ts";
import { orderSyncContract } from "./order-sync.ts";

const allTries = (start: number) =>
  [0, 1, 3, 9, 43, 179, 579, 1374].map((minutes) => start + minutes);

const broken = () => Response.json({ error: { type: "api_error" } }, { status: 500 });

export const repairContract = (
  open: (
    parts?: Partial<Pick<ShopParts, "between" | "stores">>,
  ) => ReturnType<typeof openPurchases>,
  stores: () => Layer.Layer<OrderStore | JobStore>,
) =>
  describe("the hourly repair, after it asked", () => {
    const { goTo } = ownTimes();

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const watched = (parts: Partial<Pick<ShopParts, "stores">> = {}) => {
      const events = captureEvents();
      const reads = { count: 0 };
      let isDown = false;
      let isListDown = false;
      let beforeAnswer: (() => Promise<void>) | undefined;

      const shop = open({
        ...parts,
        between: (fetcher) => async (url, init) => {
          if (!url.includes("/v1/checkout/sessions/")) {
            const answer = isListDown ? broken() : await fetcher(url, init);

            if (url.includes("/v1/disputes") && url.includes("payment_intent=")) {
              const run = beforeAnswer;

              beforeAnswer = undefined;
              await run?.();
            }

            return answer;
          }

          reads.count += 1;

          return isDown ? broken() : fetcher(url, init);
        },
      });

      const runAt = (minutes: ReadonlyArray<number>) =>
        Effect.runPromise(
          Effect.forEach(minutes, (minute) =>
            Effect.promise(() => {
              goTo(minute);

              return shop.runJobs();
            }),
          ),
        );

      const asks = () =>
        new Set(
          events
            .text()
            .split("\n")
            .filter((line) => line.includes('"job_name":"sync_stripe"'))
            .map((line) => /"job_ref":"([^"]+)"/u.exec(line)?.[1]),
        ).size;

      const failFrom = async (start: number) => {
        isDown = true;
        await runAt([start]);
        isListDown = true;
        await runAt(allTries(start).slice(1));
        isListDown = false;
      };

      return {
        ...shop,
        runAt,
        failFrom,
        setDown: (value: boolean) => {
          isDown = value;
        },
        beforeNextAnswer: (run: () => Promise<void>) => {
          beforeAnswer = run;
        },
        asked: () => [asks(), reads.count],
        forget: () => {
          reads.count = 0;
        },
      };
    };

    describe("the command that syncs one order", () => {
      orderSyncContract(() => watched(), stores);
    });

    const change = (
      { stripe }: ReturnType<typeof watched>,
      kind: "refund" | "dispute",
      { session }: Awaited<ReturnType<ReturnType<typeof watched>["bought"]>>,
    ) => {
      if (kind === "refund") {
        stripe.refund(session, 1200);
      } else {
        stripe.dispute(session, "lost");
      }
    };

    it.each([
      ["refund", "refunded"],
      ["dispute", "disputed"],
    ] as const)("does not ask about a %s again that it saved", async (kind, status) => {
      const shop = watched();
      const order = await shop.bought();

      shop.forget();
      change(shop, kind, order);
      await shop.runAt([1]);
      expect([await shop.savedStatus(order.id), shop.asked()]).toEqual([status, [1, 1]]);
      await shop.runAt([61, 121]);
      expect(shop.asked()).toEqual([1, 1]);
    });

    it("starts no second job while the first has tries left", async () => {
      const shop = watched();
      const order = await shop.bought();

      shop.forget();
      change(shop, "refund", order);
      shop.setDown(true);
      await shop.runAt([31, 32, 34, 40, 74, 95, 155, 210]);
      expect(shop.asked()).toEqual([1, 6]);
    });

    it.each([
      ["refund", "refunded"],
      ["dispute", "disputed"],
    ] as const)(
      "starts another job about a %s when the first has failed for good",
      async (kind, status) => {
        const shop = watched();
        const order = await shop.bought();

        shop.forget();
        change(shop, kind, order);
        await shop.failFrom(31);
        expect([await shop.savedStatus(order.id), shop.asked()]).toEqual(["paid", [1, 8]]);
        shop.setDown(false);
        await shop.runAt([1411]);
        expect([await shop.savedStatus(order.id), shop.asked()]).toEqual([status, [2, 9]]);
      },
    );

    it("does no harm when a person runs the first job again next to a newer one", async () => {
      const real = stores();
      const taken = new Set<PublicId>();

      const noting = Layer.effect(JobStore)(
        JobStore.use((store) =>
          Effect.succeed({
            ...store,
            claim: (claim: Parameters<typeof store.claim>[0]) =>
              Effect.tap(store.claim(claim), (found) =>
                Effect.sync(() => {
                  if (Option.isSome(found) && found.value.name === "sync_stripe") {
                    taken.add(found.value.id);
                  }
                }),
              ),
          }),
        ),
      ).pipe(Layer.provide(real));

      const shop = watched({ stores: Layer.merge(real, noting) });
      const order = await shop.bought();

      taken.clear();
      shop.forget();
      change(shop, "refund", order);
      await shop.failFrom(31);
      await shop.runAt([1411]);
      expect(shop.asked()).toEqual([2, 9]);

      const [first] = taken;

      const again = Effect.gen(function* () {
        const found = yield* findFailedJob(first ?? "");

        return found.outcome === "failed" ? yield* runJobAgain(found) : found;
      });

      expect(await Effect.runPromise(Effect.provide(again, real))).toMatchObject({
        outcome: "started",
      });
      shop.setDown(false);
      await shop.runAt([1412]);
      expect(await shop.savedStatus(order.id)).toBe("refunded");

      const asked = shop.asked();

      expect(asked[0]).toBe(2);

      const ended = await Effect.runPromise(
        Effect.provide(
          JobStore.use((store) => Effect.forEach(taken, store.look)),
          real,
        ),
      );

      expect(ended.map((each) => Option.getOrNull(each)?.status)).toEqual(["done", "done"]);
      await shop.runAt([1471]);
      expect(shop.asked()).toEqual(asked);
    });

    it(
      "gives up after three jobs that failed, and still asks about a later dispute",
      { timeout: 30_000 },
      async () => {
        const shop = watched();
        const order = await shop.bought();

        shop.forget();
        change(shop, "refund", order);
        await shop.failFrom(31);
        await shop.failFrom(1411);
        await shop.failFrom(2791);
        expect(shop.asked()).toEqual([3, 24]);
        shop.setDown(false);
        await shop.runAt([4171, 4231]);
        expect([await shop.savedStatus(order.id), shop.asked()]).toEqual(["paid", [3, 24]]);
        change(shop, "dispute", order);
        await shop.runAt([4291]);
        expect([await shop.savedStatus(order.id), shop.asked()]).toEqual(["disputed", [4, 25]]);
      },
    );
  });
