import { Effect, Option, Schema } from "effect";

import { Refused } from "../../action/action.ts";
import type { Order, OrdersContract } from "../orders.ts";
import type { OrderStoreContract, SavedOrder } from "../store.ts";

export const publicPart = ({ id, status, amount, currency, jobId }: SavedOrder): Order => ({
  id,
  status,
  amount,
  currency,
  job: jobId,
});

const ERASED = "{}";

const NO_INPUT = "null";

// The text to save. An input with no fields has a text of its own, or it would look erased.
export const textOfInput = (text: string): string => (text === ERASED ? NO_INPUT : text);

const inputIn = (saved: string) => JSON.parse(saved === NO_INPUT ? ERASED : saved);

const canStillPay = ({ status, checkoutSessionId }: SavedOrder): boolean =>
  status === "open" && checkoutSessionId !== null;

export const readPaid =
  (store: OrderStoreContract): OrdersContract["readPaid"] =>
  ({ name, input: schema }, id) =>
    Effect.gen(function* () {
      const order = Option.getOrNull(yield* store.find(id));

      if (order === null || order.action !== name || order.input === ERASED) {
        return yield* Effect.fail(new Refused("not-found"));
      }

      if (order.status !== "paid") {
        return yield* Effect.fail(
          order.status === "open"
            ? new Refused("not-paid", { payFor: canStillPay(order) ? id : null })
            : new Refused("order-closed"),
        );
      }

      const input = yield* Schema.decodeUnknownEffect(schema)(inputIn(order.input)).pipe(
        Effect.orDie,
      );

      return { input, email: order.email };
    });
