import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { execute } from "../../src/server/business/action/action.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import { publicCall } from "../support/calls.ts";
import { OrderStore, Payments, placeOrder } from "../support/orders.ts";
import { afterTheLapse, onceContract, runWith } from "./once.ts";

// Charges once for each key, as Stripe does. The first answer can get lost on its way back.
const paymentService = (losesFirstAnswer = false) => {
  const charges = new Map<string, { readonly id: string; readonly body: string }>();
  let lost = !losesFirstAnswer;

  const service = Layer.succeed(Payments)({
    charge: (key, item) =>
      Effect.suspend(() => {
        const body = JSON.stringify(item);
        const charge = charges.get(key) ?? { id: crypto.randomUUID(), body };

        charges.set(key, charge);

        if (charge.body !== body) {
          return Effect.die("The key was used for another charge");
        }

        if (!lost) {
          lost = true;

          return Effect.die("The connection broke");
        }

        return Effect.succeed(charge.id);
      }),
  });

  return { charges, service };
};

const INPUT = { item: "Tea", quantity: 1 };

export const ordersContract = (services: () => Layer.Layer<OrderStore | IdempotencyStore>) => {
  const run = runWith(services);

  onceContract(
    {
      ready: placeOrder,
      call: Effect.succeed(publicCall()),
      input: INPUT,
      other: { item: "Milk", quantity: 2 },
      effects: () => OrderStore.use((store) => store.count),
    },
    () => Layer.merge(services(), paymentService().service),
  );

  describe("an order that was saved before its payment broke", () => {
    it("is not made or charged again by a retry with the same key", async () => {
      const { charges, service } = paymentService(true);
      const call = { ...publicCall(), idempotencyKey: crypto.randomUUID() };
      const order = Effect.provide(execute(placeOrder, call, INPUT), service);
      const code = Effect.catchTag(order, "Refused", (refused) => Effect.succeed(refused.code));

      const count = () => run(OrderStore.use((store) => store.count));
      const before = await count();

      await expect(run(order)).rejects.toThrow("The connection broke");

      const retry = await run(code);

      expect((await count()) - before).toBe(1);
      expect(retry).toBe("idempotency-key-in-use");

      expect(await run(Effect.provide(order, afterTheLapse))).toMatchObject(INPUT);
      expect((await count()) - before).toBe(1);
      expect(charges.size).toBe(1);
    });
  });
};
