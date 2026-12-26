import { Clock, Effect, Layer, Option, Predicate, Schema } from "effect";

import { sha256Hex } from "../../../foundation/crypto.ts";
import { newPublicId } from "../../../foundation/ids.ts";
import { Refused } from "../../action/action.ts";
import {
  PaymentRequired,
  Payments,
  type PaymentsContract,
  type Sale,
} from "../../payments/payments.ts";
import {
  type Order,
  ORDER_MOVES,
  Orders,
  type OrdersContract,
  OrderStore,
  type OrderStoreContract,
  type SavedOrder,
  type StripeUnreachable,
} from "../orders.ts";
import { isForOrder, paymentOf, statusFrom } from "./moves.ts";
import { createSession, readSession, type StripeSettings } from "./stripe.ts";

class PaymentsAreOff extends Error {
  override readonly name = "PaymentsAreOff";
}

// Somebody has to look at the next two: money may have moved, and the order cannot say so.
class PaymentMismatch extends Error {
  override readonly name = "PaymentMismatch";
}

class ImpossibleMove extends Error {
  constructor(from: string, to: string) {
    super("Stripe says something that this order cannot become");
    this.name = `ImpossibleMove/${from}/${to}`;
  }
}

interface Shop {
  readonly store: OrderStoreContract;
  readonly stripe: StripeSettings;
}

interface Synced {
  readonly order: SavedOrder;
  // Where the buyer can still pay. Null when they cannot, or are done.
  readonly url: string | null;
}

const checkSession = (...[order, session]: Parameters<typeof isForOrder>) =>
  isForOrder(order, session)
    ? Effect.void
    : Effect.die(new PaymentMismatch("The session is not the one of this order"));

// More than one round only when another call moved the order in the meantime.
const MAX_ROUNDS = 3;

// Asks Stripe about a session and moves its order. Gives nothing for a session that is not ours.
const syncSession = (
  shop: Shop,
  sessionId: string,
  round = 1,
): Effect.Effect<Option.Option<Synced>, StripeUnreachable> =>
  Effect.gen(function* () {
    const { store, stripe } = shop;
    const found = yield* store.findBySession(sessionId);

    if (Option.isNone(found)) {
      return Option.none();
    }

    const order = found.value;
    // After the order was read. So if the order is still the same at the move, this answer is newer
    // than the one before. The clock cannot tell: it stands still in a Worker while it works.
    const reading = yield* readSession(stripe, sessionId);
    const { session } = reading;

    yield* checkSession(order, session);

    const status = statusFrom(reading);

    if (status === order.status) {
      return Option.some({ order, url: session.url });
    }

    if (status === "open" || !ORDER_MOVES[order.status].includes(status)) {
      return yield* Effect.die(new ImpossibleMove(order.status, status));
    }

    const paymentId = paymentOf(session);
    const email = paymentId === null ? null : (session.customer_details?.email ?? null);

    if (yield* store.move(order, { status, paymentId, email }, yield* Clock.currentTimeMillis)) {
      return Option.some({ order: { ...order, status }, url: null });
    }

    return round < MAX_ROUNDS
      ? yield* syncSession(shop, sessionId, round + 1)
      : yield* Effect.die(new Error("The order moved again and again"));
  });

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
        input: canonical(input),
        title: price.title,
        page: price.page(id),
        amount: price.amount,
        currency: price.currency,
      },
      yield* Clock.currentTimeMillis,
    );
  });

// Only the address of the one session that the order holds ever reaches a buyer. So a second session,
// made when the first answer was lost and Stripe forgot its key, can never take money.
const openCheckout = ({ store, stripe }: Shop, order: SavedOrder) =>
  Effect.gen(function* () {
    const session = yield* createSession(stripe, order);

    yield* checkSession(order, session);

    return yield* store.attach(order.id, session.id);
  });

const settle =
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
        return yield* Effect.fail(new Refused("idempotency-key-reused"));
      }

      // With no address, the buyer is done at Stripe and the money is on its way. The page says so.
      const payAt = url ?? `${shop.stripe.origin}${synced.page}`;

      return yield* Effect.fail(
        new PaymentRequired({ ask: { pay: "checkout", id: synced.id, payAt } }),
      );
    });

const publicPart = ({ id, status, amount, currency }: SavedOrder): Order => ({
  id,
  status,
  amount,
  currency,
});

const read =
  (store: OrderStoreContract, stripe: StripeSettings | null): OrdersContract["read"] =>
  (id) =>
    Effect.gen(function* () {
      const found = yield* store.find(id);
      const sessionId = Option.getOrNull(found)?.checkoutSessionId ?? null;

      if (
        stripe === null ||
        sessionId === null ||
        !(yield* store.takeTurn(id, yield* Clock.currentTimeMillis))
      ) {
        return Option.map(found, publicPart);
      }

      const synced = yield* syncSession({ store, stripe }, sessionId).pipe(
        Effect.map(Option.map(({ order }) => order)),
        Effect.catchTag("StripeUnreachable", () => Effect.succeed(found)),
      );

      return Option.map(synced, publicPart);
    });

const readPaid =
  (store: OrderStoreContract): OrdersContract["readPaid"] =>
  ({ name, input: schema }, id) =>
    Effect.gen(function* () {
      const order = Option.getOrNull(yield* store.find(id));

      if (order === null || order.action !== name) {
        return yield* Effect.fail(new Refused("not-found"));
      }

      if (order.status !== "paid") {
        return yield* Effect.fail(new Refused("not-paid"));
      }

      const input = yield* Schema.decodeUnknownEffect(schema)(JSON.parse(order.input)).pipe(
        Effect.orDie,
      );

      return { input, email: order.email };
    });

// Null when payments are off.
export const ordersLayer = (
  stripe: StripeSettings | null,
): Layer.Layer<Orders | Payments, never, OrderStore> =>
  Layer.merge(
    Layer.effect(Payments)(
      OrderStore.use((store) =>
        Effect.succeed({
          settle:
            stripe === null
              ? () => Effect.die(new PaymentsAreOff("An action has a price, and payments are off"))
              : settle({ store, stripe }),
        }),
      ),
    ),
    Layer.effect(Orders)(
      OrderStore.use((store) =>
        Effect.succeed({
          read: read(store, stripe),
          readPaid: readPaid(store),
          sync: ({ id }) =>
            stripe === null ? Effect.void : Effect.asVoid(syncSession({ store, stripe }, id)),
        }),
      ),
    ),
  );
