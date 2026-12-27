import { Clock, Effect, Option } from "effect";

import { JobWake } from "../../jobs/jobs.ts";
import { ORDER_MOVES } from "../orders.ts";
import { type Move, type OrderStoreContract, type SavedOrder } from "../store.ts";
import { isForOrder, paymentOf, type Reading, statusFrom } from "./moves.ts";
import { jobOf } from "./paid-job.ts";
import type { StripeNewsContract, StripeUnreachable } from "./stripe-news.ts";
import { orderNamedBy, readSession, type StripeSettings } from "./stripe.ts";

// Somebody has to look at the next two: money may have moved, and the order cannot say so.
class PaymentMismatch extends Error {
  override readonly name = "PaymentMismatch";
}

// The order is closed, and somebody has to read the refunds and disputes at Stripe.
class TooMuchToRead extends Error {
  override readonly name = "TooMuchToRead";
}

class ImpossibleMove extends Error {
  constructor(from: string, to: string) {
    super("Stripe says something that this order cannot become");
    this.name = `ImpossibleMove/${from}/${to}`;
  }
}

export interface Shop {
  readonly store: OrderStoreContract;
  readonly stripe: StripeSettings;
}

interface Synced {
  readonly order: SavedOrder;
  // Where the buyer can still pay. Null when they cannot, or are done.
  readonly url: string | null;
}

export const checkSession = (...[order, session]: Parameters<typeof isForOrder>) =>
  isForOrder(order, session)
    ? Effect.void
    : Effect.die(new PaymentMismatch("The session is not the one of this order"));

// More than one round only when another call saved an answer in the meantime. Of the calls that run at
// once, one is done in each round.
const MAX_ROUNDS = 10;

const moveFor = (order: SavedOrder, { session }: Reading, status: Move["status"], now: number) =>
  Effect.gen(function* () {
    const paymentId = paymentOf(session);
    const email = paymentId === null ? null : (session.customer_details?.email ?? null);
    const job = status === "paid" && order.jobId === null ? yield* jobOf(order, now) : null;

    return { status, paymentId, email, job } satisfies Move;
  });

// Saves what Stripe said about an order. Gives nothing when another call saved an answer first.
const save = (store: OrderStoreContract, order: SavedOrder, reading: Reading) =>
  Effect.gen(function* () {
    const status = statusFrom(reading);

    if (status === order.status) {
      // Stripe never makes a session open again, so no older answer can undo this one.
      const isSaved = status === "open" || (yield* store.confirm(order));

      return isSaved ? Option.some(order) : Option.none();
    }

    if (status === "open" || !ORDER_MOVES[order.status].includes(status)) {
      return yield* Effect.die(new ImpossibleMove(order.status, status));
    }

    const now = yield* Clock.currentTimeMillis;
    const move = yield* moveFor(order, reading, status, now);

    if (!(yield* store.move(order, move, now))) {
      return Option.none();
    }

    if (status === "paid") {
      yield* JobWake.use((wake) => wake.soon);
    }

    return Option.some({ ...order, status, jobId: move.job?.id ?? order.jobId });
  });

// Asks Stripe about a session and moves its order. Gives nothing for a session that is not ours.
export const syncSession = (
  shop: Shop,
  sessionId: string,
  round = 1,
): Effect.Effect<Option.Option<Synced>, StripeUnreachable, JobWake> =>
  Effect.gen(function* () {
    const { store, stripe } = shop;
    const found = yield* store.findBySession(sessionId);

    if (Option.isNone(found)) {
      return Option.none();
    }

    const order = found.value;
    // After the order was read. So if its version is still the same when this answer is saved, the
    // answer is newer than the one before. The clock cannot tell: on some hosts it stands
    // still while the server works.
    const reading = yield* readSession(stripe, sessionId);
    const { session } = reading;

    yield* checkSession(order, session);

    const saved = yield* save(store, order, reading);

    if (Option.isSome(saved)) {
      if (!reading.isWhole) {
        return yield* Effect.die(new TooMuchToRead("Stripe has too many refunds or disputes"));
      }

      return Option.some({ order: saved.value, url: session.url });
    }

    return round < MAX_ROUNDS
      ? yield* syncSession(shop, sessionId, round + 1)
      : yield* Effect.die(new Error("Other calls saved an answer again and again"));
  });

// A session that no order holds. Its address never reached a buyer, so it is almost always one of another
// shop on the same account. But the answer of Stripe may have been lost when it made the session.
const syncStray = (shop: Shop, sessionId: string) =>
  Effect.gen(function* () {
    const { store, stripe } = shop;
    const orderId = yield* orderNamedBy(stripe, sessionId);
    const order = Option.getOrNull(orderId === null ? Option.none() : yield* store.find(orderId));

    if (order === null) {
      return "synced";
    }

    const { session } = yield* readSession(stripe, sessionId);
    const paymentId = paymentOf(session);
    let held = order.checkoutSessionId;

    if (held === null && session.status === "complete") {
      yield* checkSession(order, session);
      held = yield* store.attach(order.id, sessionId);
    }

    if (held === sessionId) {
      yield* syncSession(shop, sessionId);

      return "synced";
    }

    return paymentId !== null && (yield* store.noteSecondPayment(order.id, paymentId))
      ? "second-payment"
      : "synced";
  });

export const sync =
  (shop: Shop): StripeNewsContract["sync"] =>
  ({ kind, id }) =>
    Effect.gen(function* () {
      if (kind === "payment-intent") {
        const order = Option.getOrNull(yield* shop.store.findByPayment(id));

        // One that no order holds is not ours, or its order still waits for the payment and then reads
        // the refunds with it.
        if (order !== null && order.checkoutSessionId !== null) {
          yield* syncSession(shop, order.checkoutSessionId);
        }

        return "synced";
      }

      return Option.isSome(yield* syncSession(shop, id)) ? "synced" : yield* syncStray(shop, id);
    });
