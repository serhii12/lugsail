import { Clock, Effect, Predicate, type Schema } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import { newPublicId } from "../../../foundation/ids.ts";
import {
  OrderKeyReused,
  PaymentRequired,
  type PaymentsContract,
  type Sale,
} from "../../payments/payments.ts";
import type { SavedOrder } from "../orders.ts";
import { saleJob } from "./paid-job.ts";
import { textOfInput } from "./saved.ts";
import { createSession, expireSession } from "./stripe.ts";
import { checkSession, type Shop, syncSession } from "./sync.ts";

// With the names in one order, so that the same input is always the same text.
const canonical = (input: Schema.Json): string =>
  JSON.stringify(input, (_name, value: Schema.Json) =>
    Predicate.isObject(value)
      ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );

const openOrder = ({ store }: Shop, { action, input, price, requestKey }: Sale) =>
  Effect.gen(function* () {
    const id = newPublicId();

    return yield* store.open(
      {
        id,
        requestKey: yield* Effect.promise(() => sha256Hex(requestKey)),
        action,
        input: textOfInput(canonical(input)),
        title: price.title,
        page: price.page(id),
        backTo: price.backTo,
        amount: price.amount,
        currency: price.currency,
        makes: saleJob(price, id),
      },
      yield* Clock.currentTimeMillis,
    );
  });

// Only the address of the one session that the order holds ever reaches a buyer, so no other session can
// take money. One whose answer was lost has an ID that nobody knows. Stripe forgets a key after 24 hours
// at the earliest, and by then it has closed that session too.
const openCheckout = ({ store, stripe }: Shop, order: SavedOrder) =>
  Effect.gen(function* () {
    const session = yield* createSession(stripe, order);

    yield* checkSession(order, session);

    const held = yield* store.attach(order.id, session.id);

    if (held !== session.id) {
      yield* expireSession(stripe, session.id);
    }

    return held;
  });

export const settle =
  (shop: Shop): PaymentsContract["settle"] =>
  (sale) =>
    Effect.gen(function* () {
      const order = yield* openOrder(shop, sale);

      const sessionId = order.checkoutSessionId ?? (yield* Effect.orDie(openCheckout(shop, order)));

      const { order: synced, url } = yield* syncSession(shop, sessionId).pipe(
        Effect.flatMap(Effect.fromOption),
        Effect.orDie,
      );

      if (synced.status === "paid") {
        return { id: synced.id, receipt: null };
      }

      if (synced.status !== "open") {
        // It stays closed. A new key is a new order.
        return yield* Effect.fail(new OrderKeyReused());
      }

      // With no address, the buyer is done at Stripe and the money is on its way. The page says so.
      const payAt = url ?? `${shop.stripe.origin}${synced.page}`;

      return yield* Effect.fail(
        new PaymentRequired({ ask: { pay: "checkout", id: synced.id, payAt } }),
      );
    });
