import { Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import type { JobStore } from "../../src/server/business/jobs/store.ts";
import type { OrderStore } from "../../src/server/business/orders/store.ts";
import { askIn, openPurchases } from "../support/purchases.ts";
import { codeOf } from "../support/requests.ts";
import type { ShopParts } from "../support/shop.ts";
import { forgetsKeys } from "./once.ts";
import { afterwardsContract } from "./payments-afterwards.ts";
import { newsContract } from "./payments-news.ts";
import { repairContract } from "./payments-repair.ts";

// From the click to the paid result, against a fake Stripe. The stores are read late, because a real
// database is opened in beforeAll.
export const paymentsContract = (
  stores: () => Layer.Layer<OrderStore | JobStore>,
  keys: () => Layer.Layer<IdempotencyStore>,
  events: NonNullable<ShopParts["events"]>,
) => {
  const open = (parts: Partial<ShopParts> = {}) =>
    openPurchases({ keys: keys(), events, stores: stores(), ...parts });

  // Each call runs, as if the claim of the one before had lapsed.
  const lapsed = () => Layer.provide(forgetsKeys, keys());

  describe("a purchase", () => {
    it.each([
      ["results", { amount: 1200, currency: "usd" }, "Ticket", "/"],
      ["posters", { amount: 100, currency: "eur" }, "Poster", "/posters?all=1"],
    ] as const)(
      "asks Stripe for the price of %s in the code, and says where the buyer goes after",
      async (thing, price, productName, backTo) => {
        const { buy, readOrder, stripe } = open();
        const { id, payAt } = await askIn(await buy(undefined, undefined, { thing }));
        const session = stripe.pay(payAt);

        expect(session).toMatchObject({
          client_reference_id: id,
          amount_total: price.amount,
          currency: price.currency,
          productName,
          success_url: `http://localhost:5173/r?id=${id}`,
          cancel_url: `http://localhost:5173${backTo}`,
          metadata: { order: id },
          payment: { metadata: { order: id } },
        });
        expect(await (await readOrder(id)).json()).toEqual({
          id,
          status: "paid",
          ...price,
          job: expect.stringMatching(/^[\w-]{43}$/u),
        });
      },
    );

    it("opens the result only when Stripe says that it is paid", async () => {
      const { ask, stripe, readOrder, readResult, sync } = open();
      const { id, payAt } = await ask();
      const before = await readResult(id);

      expect([before.status, await codeOf(before)]).toEqual([409, "not-paid"]);

      const { id: sessionId } = stripe.pay(payAt);

      // The buyer came back, but nobody asked Stripe yet.
      expect((await readResult(id)).status).toBe(409);
      await sync(sessionId);
      expect(await (await readOrder(id)).json()).toEqual({
        id,
        status: "paid",
        amount: 1200,
        currency: "usd",
        job: expect.stringMatching(/^[\w-]{43}$/u),
      });
      expect(await (await readResult(id)).json()).toEqual({
        text: "hello",
        email: "ana@example.com",
      });
    });

    it("learns that it is paid from the page alone, when no webhook comes", async () => {
      const { ask, stripe, statusOf } = open();
      const { id, payAt } = await ask();

      stripe.pay(payAt);
      expect(await statusOf(id)).toBe("paid");
    });

    it("gives one key one order and one place to pay, whatever comes between", async () => {
      const { ask, buy, stripe } = open();
      const key = crypto.randomUUID();
      const first = await ask(key);

      stripe.forgetKeys();
      expect(await ask(key)).toEqual(first);
      expect(stripe.sessions.size).toBe(1);

      const other = await buy(key, { text: "bye" });
      const poster = await buy(key, undefined, { thing: "posters" });

      expect([await codeOf(other), await codeOf(poster)]).toEqual([
        "idempotency-key-reused",
        "idempotency-key-reused",
      ]);
    });

    it("asks for the money in one place when the answer of Stripe was lost", async () => {
      let isLost = true;

      const { ask, buy, stripe, statusOf } = open({
        keys: lapsed(),
        between: (fetcher) => async (url, init) => {
          const response = await fetcher(url, init);

          return isLost ? Promise.reject(new Error("The connection broke")) : response;
        },
      });

      const key = crypto.randomUUID();

      expect((await buy(key)).status).toBe(500);
      expect((await buy(key)).status).toBe(500);
      // The second try had the same key.
      expect(stripe.sessions.size).toBe(1);
      isLost = false;
      stripe.forgetKeys();

      const { id, payAt } = await ask(key);

      // Nobody ever got the address of the first one, so nobody can pay there.
      expect([...stripe.sessions.values()].map((made) => made.client_reference_id)).toEqual([
        id,
        id,
      ]);
      expect((await ask(key)).payAt).toBe(payAt);
      stripe.pay(payAt);
      expect(await statusOf(id)).toBe("paid");
    });

    it("sends five clicks at once to one place, also when Stripe makes five sessions", async () => {
      const { promise: allAsked, resolve } = Promise.withResolvers<void>();
      let asked = 0;

      const { ask, stripe } = open({
        keys: lapsed(),
        between: (fetcher) => async (url, init) => {
          if (init.method !== "POST") {
            return fetcher(url, init);
          }

          asked += 1;

          if (asked === 5) {
            resolve();
          }

          await allAsked;

          // As if Stripe had forgotten the key each time.
          const headers = new Headers(init.headers);

          headers.set("idempotency-key", crypto.randomUUID());

          return fetcher(url, { ...init, headers });
        },
      });

      const key = crypto.randomUUID();
      const places = await Promise.all(Array.from({ length: 5 }, () => ask(key)));

      expect(stripe.sessions.size).toBe(5);
      expect(places).toEqual(places.map(() => places[0]));

      // Nobody will see the other four, so they are closed.
      const states = [...stripe.sessions.values()].map(({ status }) => status);

      expect(states.toSorted()).toEqual(["expired", "expired", "expired", "expired", "open"]);
    });

    it("gets past a failure that Stripe saved under its key, with the same click", async () => {
      const { ask, buy, stripe, statusOf } = open({ keys: lapsed() });
      const key = crypto.randomUUID();

      stripe.breakNext(2);
      expect([(await buy(key)).status, (await buy(key)).status]).toEqual([500, 500]);

      const { id, payAt } = await ask(key);

      expect((await ask(key)).payAt).toBe(payAt);
      stripe.pay(payAt);
      expect(await statusOf(id)).toBe("paid");
      expect(stripe.sessions.size).toBe(1);
    });

    it.each([
      ["another amount", { amount_total: 1 }],
      ["another currency", { currency: "jpy" }],
      ["another order", { client_reference_id: "someone-else" }],
    ])("never opens an order for %s", async (_case, wrong) => {
      const { ask, stripe, readOrder, readResult } = open();
      const { id, payAt } = await ask();

      Object.assign(stripe.pay(payAt), wrong);
      expect((await readOrder(id)).status).toBe(500);
      expect((await readResult(id)).status).toBe(409);
    });

    it("waits for a payment that takes days, and never asks for the money twice", async () => {
      const { ask, stripe, statusOf, sync } = open();
      const key = crypto.randomUUID();
      const { id, payAt } = await ask(key);
      const session = stripe.startDebit(payAt);

      await sync(session.id);
      expect(await statusOf(id)).toBe("open");
      expect((await ask(key)).payAt).toBe(`http://localhost:5173/r?id=${id}`);

      stripe.endDebit(session, true);
      await sync(session.id);
      expect(await statusOf(id)).toBe("paid");
    });

    it("closes for good when the session ends or the debit fails, and the key sells no more", async () => {
      const { ask, buy, stripe, statusOf, sync } = open();
      const key = crypto.randomUUID();
      const ended = await ask(key);
      const failed = await ask();
      const debit = stripe.startDebit(failed.payAt);

      stripe.expire(ended.payAt);
      stripe.endDebit(debit, false);
      await sync(debit.id);

      expect([await statusOf(ended.id), await statusOf(failed.id)]).toEqual(["expired", "expired"]);
      expect(await codeOf(await buy(key))).toBe("idempotency-key-reused");
    });

    it("shows the saved order when Stripe does not answer, and asks once in five seconds", async () => {
      let asked = 0;
      let isDown = false;

      const { ask, statusOf } = open({
        between: (fetcher) => (url, init) => {
          asked += 1;

          return isDown ? Promise.resolve(new Response(null, { status: 503 })) : fetcher(url, init);
        },
      });

      const { id } = await ask();

      asked = 0;
      isDown = true;
      expect([await statusOf(id), await statusOf(id)]).toEqual(["open", "open"]);
      expect(asked).toBe(1);
    });

    it("ignores a session that is not ours, and hides the order of another product", async () => {
      const { buy, readOrder, readResult, stripe, sync } = open();

      await expect(sync("cs_of_someone_else")).resolves.toBe("synced");

      const poster = await askIn(await buy(undefined, undefined, { thing: "posters" }));
      const { id } = stripe.pay(poster.payAt);

      await sync(id);
      expect((await readOrder(poster.id)).status).toBe(200);
      expect((await readResult(poster.id)).status).toBe(404);
    });

    // The published schema counts characters, and an emoji is one of them.
    it("takes an address of 254 characters, also of emoji, and refuses one more", async () => {
      const { resendLinks } = open();
      const longest = `${"🦊".repeat(247)}@a.test`;

      expect((await resendLinks(longest)).status).toBe(200);
      expect((await resendLinks(`🦊${longest}`)).status).toBe(422);
    });

    it("takes no address with half of an emoji, which no database can keep", async () => {
      const { resendLinks } = open();

      expect((await resendLinks("ana\u{D800}@a.test")).status).toBe(422);
    });
  });

  afterwardsContract(open);
  newsContract(open);

  repairContract(open, stores);
};
