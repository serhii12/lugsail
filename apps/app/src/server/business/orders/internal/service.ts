import { Clock, Effect, Layer, Option } from "effect";

import { Payments } from "../../payments/payments.ts";
import { Orders, type OrdersContract, OrderStore } from "../orders.ts";
import { catchUp } from "./catch-up.ts";
import { publicPart, readPaid } from "./saved.ts";
import { settle } from "./settle.ts";
import type { StripeSettings } from "./stripe.ts";
import { type Shop, sync, syncSession } from "./sync.ts";
import { hear } from "./webhook.ts";

const read =
  (shop: Shop): OrdersContract["read"] =>
  (id) =>
    Effect.gen(function* () {
      const { store } = shop;
      const found = yield* store.find(id);
      const sessionId = Option.getOrNull(found)?.checkoutSessionId ?? null;

      if (sessionId === null || !(yield* store.takeTurn(id, yield* Clock.currentTimeMillis))) {
        return Option.map(found, publicPart);
      }

      const synced = yield* syncSession(shop, sessionId).pipe(
        Effect.map(Option.map(({ order }) => order)),
        Effect.catchTag("StripeUnreachable", () => Effect.succeed(found)),
      );

      return Option.map(synced, publicPart);
    });

export const ordersThroughStripe = (
  stripe: StripeSettings,
): Layer.Layer<Orders | Payments, never, OrderStore> =>
  Layer.merge(
    Layer.effect(Payments)(
      Effect.map(OrderStore, (store) => ({ settle: settle({ store, stripe }) })),
    ),
    Layer.effect(Orders)(
      Effect.map(OrderStore, (store) => {
        const shop = { store, stripe };

        return {
          read: read(shop),
          readPaid: readPaid(store),
          hear: hear(shop),
          sync: sync(shop),
          catchUp: catchUp(shop),
        };
      }),
    ),
  );
