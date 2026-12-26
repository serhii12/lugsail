import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { execute } from "../../src/server/business/action/action.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { publicCall } from "../support/calls.ts";
import { OrderStore, type Paid, Payments, placeOrder } from "../support/orders.ts";
import { type FindKey, forgetsKeys, onceContract, runWith } from "./once.ts";

interface Charge extends Paid {
  readonly id: string;
}

// Charges once for each key that it still knows, and finds a charge right after it was made, as
// Stripe does. It does what it is asked also when the answer gets lost on the way back.
const paymentService = () => {
  const charges: Charge[] = [];
  const keys = new Map<string, Charge>();
  const lost = new Set<"charge" | "find">();

  const answer = <A>(call: "charge" | "find", value: A) =>
    lost.has(call) ? Effect.die("The connection broke") : Effect.succeed(value);

  const service = Layer.succeed(Payments)({
    charge: (key, paid) =>
      Effect.suspend(() => {
        const charge = keys.get(key) ?? { id: crypto.randomUUID(), ...paid };

        if (!keys.has(key)) {
          keys.set(key, charge);
          charges.push(charge);
        }

        return answer("charge", charge.id);
      }),
    find: (orderId) =>
      Effect.suspend(() =>
        answer("find", charges.find((charge) => charge.orderId === orderId)?.id ?? null),
      ),
  });

  return { charges, keys, lost, service };
};

const INPUT = { item: "Tea", quantity: 1 };

export const ordersContract = (
  services: () => Layer.Layer<OrderStore | IdempotencyStore>,
  findKey: FindKey | null,
) => {
  const shared = paymentService();

  onceContract(
    {
      ready: placeOrder,
      call: () => Effect.succeed(publicCall()),
      input: INPUT,
      other: { item: "Milk", quantity: 2 },
      effects: () => OrderStore.use((store) => store.count),
      outside: () => shared.charges.length,
      refused: {},
    },
    () => Layer.merge(services(), shared.service),
    findKey,
  );

  describe("an order that is paid at another service", () => {
    const run = runWith(services);

    const count = () => run(OrderStore.use((store) => store.count));

    // Each call runs, because the gate forgot the key.
    const start = () => {
      const { service, ...payments } = paymentService();
      const call = { ...publicCall(), idempotencyKey: crypto.randomUUID() };
      const gate = Layer.merge(forgetsKeys, service);

      return {
        ...payments,
        order: () => run(Effect.provide(execute(placeOrder, call, INPUT), gate)),
      };
    };

    it("is charged once for what was ordered, and then needs the service no more", async () => {
      const { charges, lost, order } = start();
      const answer = await order();

      lost.add("charge").add("find");

      expect(await order()).toEqual(answer);
      expect(charges).toEqual([{ id: answer.receipt, orderId: answer.id, ...INPUT }]);
    });

    it("is not charged again when the answer was lost and the service forgot its key", async () => {
      const { charges, keys, lost, order } = start();
      const before = await count();

      lost.add("charge");
      await expect(order()).rejects.toThrow("The connection broke");

      keys.clear();
      lost.clear();
      lost.add("find");
      await expect(order()).rejects.toThrow("The connection broke");

      lost.clear();

      const answer = await order();

      expect(charges).toEqual([{ id: answer.receipt, orderId: answer.id, ...INPUT }]);
      expect((await count()) - before).toBe(1);
    });
  });
};
