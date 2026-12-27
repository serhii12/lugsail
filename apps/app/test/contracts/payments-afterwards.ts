import { describe, expect, it } from "vite-plus/test";

import type { openPurchases } from "../support/purchases.ts";
import type { Fetcher, ShopParts } from "../support/shop.ts";

// Holds the answers of Stripe from when `start` is called. Each call of `next` waits for one more
// reading, and gives what lets it go.
const holding = () => {
  const held: Array<PromiseWithResolvers<void>> = [];
  const waiting: Array<PromiseWithResolvers<void>> = [];
  let isOn = false;

  return {
    start: () => {
      isOn = true;
    },
    stop: () => {
      isOn = false;
    },
    next: async () => {
      const arrived = Promise.withResolvers<void>();

      waiting.push(arrived);
      await arrived.promise;

      return held.at(-1)?.resolve;
    },
    between:
      (fetcher: Fetcher): Fetcher =>
      async (url, init) => {
        const response = await fetcher(url, init);

        if (isOn && url.includes("/disputes")) {
          const answer = Promise.withResolvers<void>();

          held.push(answer);
          waiting.shift()?.resolve();
          await answer.promise;
        }

        return response;
      },
  };
};

// What Stripe says once the buyer has paid, in whichever order it arrives.
export const afterwardsContract = (
  open: (parts?: Pick<ShopParts, "between">) => ReturnType<typeof openPurchases>,
) =>
  describe("a paid order", () => {
    // Both ask Stripe about the same open order. One before the refund, and one after it.
    it.each([
      ["older", [0, 1]],
      ["newer", [1, 0]],
    ] as const)(
      "ends refunded when the %s of two answers arrives first",
      async (_case, [first, last]) => {
        const hold = holding();
        const { ask, stripe, readResult, statusOf, sync } = open({ between: hold.between });
        const { id, payAt } = await ask();
        const session = stripe.pay(payAt);

        hold.start();

        const older = hold.next();
        const before = sync(session.id);
        const letOlderGo = await older;

        stripe.refund(session, 1200);

        const newer = hold.next();
        const after = sync(session.id);
        const letNewerGo = await newer;

        hold.stop();

        const calls = [before, after];
        const letGo = [letOlderGo, letNewerGo];

        letGo[first]?.();
        await calls[first];
        letGo[last]?.();
        await calls[last];

        expect([await statusOf(id), (await readResult(id)).status]).toEqual(["refunded", 409]);
      },
    );

    // The newer answer is what the order already says, so it changes nothing.
    it.each([
      ["paid", "refunded", 409],
      ["refunded", "paid", 200],
    ] as const)(
      "drops a late answer that says %s when a newer one said %s again",
      async (_late, status, result) => {
        const hold = holding();
        const { bought, stripe, readResult, statusOf, sync } = open({ between: hold.between });
        const { id, session } = await bought();
        const refund = stripe.refund(session, 1200);

        if (status === "refunded") {
          await sync(session.id);
          refund.status = "failed";
        }

        hold.start();

        const asked = hold.next();
        const late = sync(session.id);
        const letGo = await asked;

        hold.stop();

        if (status === "refunded") {
          stripe.refund(session, 1200);
        } else {
          refund.status = "failed";
        }

        await sync(session.id);
        letGo?.();
        await late;

        expect([await statusOf(id), (await readResult(id)).status]).toEqual([status, result]);
      },
    );

    it("makes what was paid for once, also when it is paid again after a refund", async () => {
      const { bought, mailsFor, runJobs, statusOf, stripe, sync } = open();
      const { id, session } = await bought();
      const refund = stripe.refund(session, 1200);

      await Promise.all([sync(session.id), sync(session.id)]);
      // The job was there before the refund, and its first step sees it.
      await runJobs();
      expect(mailsFor(id)).toBe(0);

      const other = await bought();

      await runJobs();
      expect(mailsFor(other.id)).toBe(1);

      const again = stripe.refund(other.session, 1200);

      await sync(other.session.id);
      [refund.status, again.status] = ["failed", "failed"];
      await sync(other.session.id);
      await runJobs();
      expect([await statusOf(other.id), mailsFor(other.id)]).toEqual(["paid", 1]);
    });

    it("finds the refund or the dispute that is not on the first page", async () => {
      const { bought, readResult, statusOf, stripe, sync } = open();
      const refunded = await bought();
      const disputed = await bought();

      stripe.refund(refunded.session, 1200);
      stripe.dispute(disputed.session, "lost");

      for (let count = 0; count < 100; count += 1) {
        stripe.refund(refunded.session, 1200, "failed");
        stripe.dispute(disputed.session, "won");
      }

      await sync(refunded.session.id);
      await sync(disputed.session.id);
      expect([await statusOf(refunded.id), await statusOf(disputed.id)]).toEqual([
        "refunded",
        "disputed",
      ]);
      expect((await readResult(refunded.id)).status).toBe(409);
    });

    it("closes an order with more refunds than we read, and fails so that somebody looks", async () => {
      const { bought, readResult, stripe, sync } = open();
      const { id, session } = await bought();

      expect((await readResult(id)).status).toBe(200);

      for (let count = 0; count < 1_001; count += 1) {
        stripe.refund(session, 1, "failed");
      }

      await expect(sync(session.id)).rejects.toMatchObject({ name: "TooMuchToRead" });
      expect((await readResult(id)).status).toBe(409);
    });

    it("closes and opens again as the money goes back and forth", async () => {
      const { bought, readResult, statusOf, stripe, sync } = open();
      const { id, session } = await bought();

      const now = async () => {
        await sync(session.id);

        return [await statusOf(id), (await readResult(id)).status];
      };

      stripe.refund(session, 500);
      expect(await now()).toEqual(["paid", 200]);

      const rest = stripe.refund(session, 700);

      expect(await now()).toEqual(["refunded", 409]);
      rest.status = "failed";
      expect(await now()).toEqual(["paid", 200]);

      const dispute = stripe.dispute(session, "needs_response");

      expect(await now()).toEqual(["disputed", 409]);
      dispute.status = "won";
      expect(await now()).toEqual(["paid", 200]);
    });
  });
