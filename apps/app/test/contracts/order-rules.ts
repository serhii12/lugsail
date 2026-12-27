import { Effect, Layer, Option } from "effect";
import { expect, it } from "vite-plus/test";

import { JobStore } from "../../src/server/business/jobs/store.ts";
import { ordersWithoutPayments } from "../../src/server/business/orders/internal/without-payments.ts";
import { Orders, type OrderStatus } from "../../src/server/business/orders/orders.ts";
import { readPaidInJob } from "../../src/server/business/orders/ready.ts";
import {
  type NewOrder,
  OrderStore,
  type OrderStoreContract,
} from "../../src/server/business/orders/store.ts";
import type { PublicId } from "../../src/server/foundation/ids.ts";
import { ready } from "../support/shop-products.ts";
import { claimOf } from "./job-store.ts";
import { moveTo, newJob, newOrder, NOW } from "./order-database.ts";

const SOLD = { buy_result: ready.buyResult.action, buy_poster: ready.buyPoster.action };

// The buyer paid first, but for the two statuses that never had a payment.
const WAYS: Readonly<Record<OrderStatus, ReadonlyArray<Exclude<OrderStatus, "open">>>> = {
  open: [],
  paid: ["paid"],
  expired: ["expired"],
  refunded: ["paid", "refunded"],
  disputed: ["paid", "disputed"],
};

const follow = (store: OrderStoreContract, id: PublicId, status: OrderStatus, name: string) =>
  Effect.forEach(WAYS[status], (to) =>
    Effect.gen(function* () {
      const order = Option.getOrThrow(yield* store.find(id));
      const job = to === "paid" ? { ...newJob(), name } : null;

      yield* store.move(order, { ...moveTo(to), job }, NOW);
    }),
  );

// `erase` is what the owner runs. Null for a store that is not a database, which takes an order that is
// erased from the start.
export const orderRulesContract = (
  services: () => Layer.Layer<OrderStore | JobStore>,
  erase: ((id: PublicId) => Promise<void>) | null,
) => {
  // What an order in this status gives to a reader and to its job.
  const answersOf = (status: OrderStatus, change: Partial<NewOrder> = {}, isErased = false) =>
    Effect.gen(function* () {
      const store = yield* OrderStore;
      const name = crypto.randomUUID();
      const order = { ...newOrder(), ...change };
      const sold = order.action === "buy_poster" ? SOLD.buy_poster : SOLD.buy_result;

      yield* store.open(isErased && erase === null ? { ...order, input: "{}" } : order, NOW);
      yield* store.attach(order.id, `cs_${order.id}`);
      yield* follow(store, order.id, status, name);

      if (isErased && erase !== null) {
        yield* Effect.promise(() => erase(order.id));
      }

      return {
        reader: yield* Orders.use((orders) => orders.readPaid(sold, order.id)).pipe(
          Effect.match({
            onSuccess: ({ input }) => input,
            onFailure: ({ code, payFor }) => (payFor === order.id ? `${code}, pay for it` : code),
          }),
        ),
        inJob: yield* readPaidInJob(sold, order.id).pipe(
          Effect.match({ onSuccess: () => "made", onFailure: ({ outcome }) => outcome }),
        ),
        // Whether a runner gets the job that the order started.
        runs: Option.isSome(yield* JobStore.use((jobs) => jobs.claim(claimOf(name, { now: NOW })))),
      };
    }).pipe(
      Effect.provide(ordersWithoutPayments.pipe(Layer.provideMerge(services()))),
      Effect.runPromise,
    );

  it.each<[OrderStatus, Awaited<ReturnType<typeof answersOf>>]>([
    ["open", { reader: "not-paid, pay for it", inJob: "on-hold", runs: false }],
    ["paid", { reader: { text: "hello" }, inJob: "made", runs: true }],
    ["expired", { reader: "order-closed", inJob: "on-hold", runs: false }],
    ["refunded", { reader: "order-closed", inJob: "on-hold", runs: false }],
    ["disputed", { reader: "order-closed", inJob: "on-hold", runs: false }],
  ])(
    "gives a reader and the job of an order that is %s what the rules say",
    async (status, answers) => {
      expect(await answersOf(status)).toEqual(answers);

      // Erased input is not found in any status, and its job ends.
      expect(await answersOf(status, {}, true)).toMatchObject({
        reader: "not-found",
        inJob: "give-up",
      });
    },
  );

  it("gives an action that takes no input its empty input, and does not call it erased", async () => {
    expect(await answersOf("paid", { action: "buy_poster", input: "null" })).toEqual({
      reader: {},
      inJob: "made",
      runs: true,
    });
  });
};
