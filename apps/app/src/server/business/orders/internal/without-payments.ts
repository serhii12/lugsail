import { Effect, Layer, Option } from "effect";

import { Payments } from "../../payments/payments.ts";
import { Orders } from "../orders.ts";
import { OrderStore } from "../store.ts";
import { publicPart, readPaid } from "./saved.ts";
import { PaymentsOff, StripeNews } from "./stripe-news.ts";

class PaymentsAreOff extends Error {
  override readonly name = "PaymentsAreOff";
}

// Shows what was sold before, and sells nothing. It must not import stripe.ts, so that an app that sells
// nothing carries no code for it.
export const ordersWithoutPayments: Layer.Layer<Orders | Payments | StripeNews, never, OrderStore> =
  Layer.mergeAll(
    Layer.succeed(Payments)({
      settle: () => Effect.die(new PaymentsAreOff("An action has a price, and payments are off")),
    }),
    Layer.effect(Orders)(
      Effect.map(OrderStore, (store) => ({
        read: (id) => Effect.map(store.find(id), Option.map(publicPart)),
        readPaid: readPaid(store),
        wayToPay: () => Effect.succeed({ isOpen: true, payAt: null }),
        hear: () => Effect.succeed(false),
      })),
    ),
    Layer.succeed(StripeNews)({
      // During a deploy, the other release may have payments on.
      sync: () => Effect.fail(new PaymentsOff()),
      catchUp: () =>
        Effect.die(new PaymentsAreOff("Only a release with payments on runs the repair")),
    }),
  );
