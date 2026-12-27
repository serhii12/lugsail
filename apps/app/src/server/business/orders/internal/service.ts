import { Clock, Effect, Layer, Option } from "effect";

import type { PublicId } from "../../../foundation/ids.ts";
import type { JobWake } from "../../jobs/jobs.ts";
import { Payments } from "../../payments/payments.ts";
import { Orders, type OrdersContract } from "../orders.ts";
import { OrderStore, type SavedOrder } from "../store.ts";
import { catchUp } from "./catch-up.ts";
import { publicPart, readPaid } from "./saved.ts";
import { settle } from "./settle.ts";
import { StripeNews } from "./stripe-news.ts";
import type { StripeSettings } from "./stripe.ts";
import { type Shop, sync, syncSession } from "./sync.ts";
import { hear } from "./webhook.ts";

// Asks Stripe about an open order at most once in five seconds. Gives the order as it is saved when it is
// not the time to ask, or when Stripe does not answer.
const lookAt =
  (shop: Shop, payAt: Map<PublicId, string>) =>
  (id: PublicId): Effect.Effect<Option.Option<SavedOrder>, never, JobWake> =>
    Effect.gen(function* () {
      const { store } = shop;
      const found = yield* store.find(id);
      const sessionId = Option.getOrNull(found)?.checkoutSessionId ?? null;

      if (sessionId === null || !(yield* store.takeTurn(id, yield* Clock.currentTimeMillis))) {
        return found;
      }

      const synced = yield* syncSession(shop, sessionId).pipe(
        Effect.catchTag("StripeUnreachable", () => Effect.succeed(Option.none())),
      );

      if (Option.isNone(synced)) {
        return found;
      }

      const { order, url } = synced.value;

      if (order.status === "open" && url !== null) {
        payAt.set(id, url);
      }

      return Option.some(order);
    });

const throughStripe = (shop: Shop): OrdersContract => {
  // Made anew for each request, so what the first look finds counts for the whole request.
  const payAt = new Map<PublicId, string>();
  const look = lookAt(shop, payAt);

  return {
    read: (id) => Effect.map(look(id), Option.map(publicPart)),
    readPaid: readPaid(shop.store),
    wayToPay: (id) =>
      Effect.suspend(() => {
        const known = payAt.get(id);

        return known === undefined
          ? Effect.map(look(id), (order) => ({
              isOpen: Option.getOrNull(order)?.status === "open",
              payAt: payAt.get(id) ?? null,
            }))
          : Effect.succeed({ isOpen: true, payAt: known });
      }),
    hear: hear(shop),
  };
};

export const ordersThroughStripe = (
  stripe: StripeSettings,
): Layer.Layer<Orders | Payments | StripeNews, never, OrderStore> =>
  Layer.mergeAll(
    Layer.effect(Payments)(
      Effect.map(OrderStore, (store) => ({ settle: settle({ store, stripe }) })),
    ),
    Layer.effect(Orders)(Effect.map(OrderStore, (store) => throughStripe({ store, stripe }))),
    Layer.effect(StripeNews)(
      Effect.map(OrderStore, (store) => ({
        sync: sync({ store, stripe }),
        catchUp: catchUp({ store, stripe }),
      })),
    ),
  );
