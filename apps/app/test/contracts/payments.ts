import { Layer, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { readProblem } from "../../src/client/problem.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import type { OrderStore } from "../../src/server/business/orders/orders.ts";
import { codeOf } from "../support/requests.ts";
import { openShop, type ShopParts } from "../support/shop.ts";
import { forgetsKeys } from "./once.ts";

const decodeStatus = Schema.decodeUnknownSync(Schema.Struct({ status: Schema.String }));

// From the click to the paid result, against a fake Stripe. `orders` is read late, because a real
// database is opened in beforeAll.
export const paymentsContract = (orders: () => Layer.Layer<OrderStore>) => {
  const open = (parts: Omit<ShopParts, "orders"> = {}) => {
    const shop = openShop({ ...parts, orders: orders() });

    const ask = async (key?: string) => {
      const payment = readProblem(await (await shop.buy(key)).json())?.payment;

      if (payment === undefined || payment === null) {
        throw new Error("The answer does not say where to pay");
      }

      return payment;
    };

    const statusOf = async (id: string) =>
      decodeStatus(await (await shop.readOrder(id)).json()).status;

    const bought = async () => {
      const { id, payAt } = await ask();
      const session = shop.stripe.pay(payAt);

      await shop.sync(session.id);

      return { id, session };
    };

    return { ...shop, ask, bought, statusOf };
  };

  // Each call runs, as if the claim of the one before had lapsed.
  const keys = Layer.provide(forgetsKeys, memoryIdempotencyStore());

  describe("a purchase", () => {
    it("asks Stripe for the price in the code, and comes back to the page of the order", async () => {
      const { ask, stripe } = open();
      const { id } = await ask();

      expect([...stripe.sessions.values()]).toMatchObject([
        {
          client_reference_id: id,
          amount_total: 1200,
          currency: "usd",
          success_url: `http://localhost:5173/r?id=${id}`,
        },
      ]);
    });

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
      const poster = await buy(key, { text: "hello" }, "posters");

      expect([await codeOf(other), await codeOf(poster)]).toEqual([
        "idempotency-key-reused",
        "idempotency-key-reused",
      ]);
    });

    it("asks for the money in one place when the answer of Stripe was lost", async () => {
      let isLost = true;

      const { ask, buy, stripe, statusOf } = open({
        keys,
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
        keys,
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

    // Both ask Stripe about the same open order. One before the refund, and one after it.
    it.each([
      ["older", [0, 1]],
      ["newer", [1, 0]],
    ] as const)(
      "ends refunded when the %s of two answers arrives first",
      async (_case, arrival) => {
        const answers: Array<PromiseWithResolvers<void>> = [];
        const waiting = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;

        const { ask, stripe, readResult, statusOf, sync } = open({
          between: (fetcher) => async (url, init) => {
            const response = await fetcher(url, init);

            if (url.includes("/disputes") && answers.length < waiting.length) {
              const answer = Promise.withResolvers<void>();

              waiting[answers.push(answer) - 1]?.resolve();
              await answer.promise;
            }

            return response;
          },
        });

        const { id, payAt } = await ask();
        const session = stripe.pay(payAt);
        const before = sync(session.id);

        await waiting[0].promise;
        stripe.refund(session, 1200);

        const after = sync(session.id);

        await waiting[1].promise;

        const calls = [before, after];
        const [first, last] = arrival;

        answers[first]?.resolve();
        await calls[first];
        answers[last]?.resolve();
        await calls[last];

        expect([await statusOf(id), (await readResult(id)).status]).toEqual(["refunded", 409]);
      },
    );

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

      await expect(sync("cs_of_someone_else")).resolves.toBeUndefined();

      const poster = readProblem(
        await (await buy(undefined, { text: "hello" }, "posters")).json(),
      )?.payment;

      const { id } = stripe.pay(poster?.payAt ?? "");

      await sync(id);
      expect((await readOrder(poster?.id ?? "")).status).toBe(200);
      expect((await readResult(poster?.id ?? "")).status).toBe(404);
    });
  });
};
