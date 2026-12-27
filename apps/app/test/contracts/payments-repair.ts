import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { captureEvents } from "../support/logs.ts";
import { ownTimes } from "../support/own-time.ts";
import type { openPurchases } from "../support/purchases.ts";
import type { ShopParts } from "../support/shop.ts";

// All eight tries of a job that starts at this minute. Each is after the longest wait before it.
const allTries = (start: number) =>
  [0, 1, 3, 9, 43, 179, 579, 1374].map((minutes) => start + minutes);

const broken = () => Response.json({ error: { type: "api_error" } }, { status: 500 });

// How often the repair asks Stripe about one refund or dispute.
export const repairContract = (
  open: (parts?: Pick<ShopParts, "between">) => ReturnType<typeof openPurchases>,
) =>
  describe("the hourly repair, after it asked", () => {
    const { goTo } = ownTimes();

    afterEach(() => {
      vi.restoreAllMocks();
    });

    // Counts the reads of a session and the jobs that asked, and can take Stripe down.
    const watched = () => {
      const events = captureEvents();
      const reads = { count: 0 };
      let isDown = false;
      let isListDown = false;

      const shop = open({
        between: (fetcher) => async (url, init) => {
          if (!url.includes("/v1/checkout/sessions/")) {
            return isListDown ? broken() : fetcher(url, init);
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

      // Each job that ran a step has a line with its ID.
      const asks = () =>
        new Set(
          events
            .text()
            .split("\n")
            .filter((line) => line.includes('"job_name":"sync_stripe"'))
            .map((line) => /"job_ref":"([^"]+)"/u.exec(line)?.[1]),
        ).size;

      // The repair starts a job at this minute, and finds nothing more until all tries of that job failed.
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
        // The first is how many jobs asked, and the second how often they did.
        asked: () => [asks(), reads.count],
        forget: () => {
          reads.count = 0;
        },
      };
    };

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
        // Stripe still lists the refund for two more hours.
        await shop.runAt([4171, 4231]);
        expect([await shop.savedStatus(order.id), shop.asked()]).toEqual(["paid", [3, 24]]);
        change(shop, "dispute", order);
        await shop.runAt([4291]);
        expect([await shop.savedStatus(order.id), shop.asked()]).toEqual(["disputed", [4, 25]]);
      },
    );
  });
