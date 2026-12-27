import { Effect, Layer, Option } from "effect";

import { Payments } from "../../payments/payments.ts";
import { Orders, OrderStore, PaymentsOff } from "../orders.ts";
import { publicPart, readPaid } from "./saved.ts";

class PaymentsAreOff extends Error {
  override readonly name = "PaymentsAreOff";
}

// Shows what was sold before, and sells nothing. It must not import stripe.ts, so that an app that sells
// nothing carries no code for it.
export const ordersWithoutPayments: Layer.Layer<Orders | Payments, never, OrderStore> = Layer.merge(
  Layer.succeed(Payments)({
    settle: () => Effect.die(new PaymentsAreOff("An action has a price, and payments are off")),
  }),
  Layer.effect(Orders)(
    Effect.map(OrderStore, (store) => ({
      read: (id) => Effect.map(store.find(id), Option.map(publicPart)),
      readPaid: readPaid(store),
      payAt: () => Effect.succeed(null),
      hear: () => Effect.succeed(false),
      // During a deploy, the other release may have payments on.
      sync: () => Effect.fail(new PaymentsOff()),
      catchUp: () => Effect.void,
    })),
  ),
);
