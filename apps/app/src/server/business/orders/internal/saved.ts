import { Effect, Option, Schema } from "effect";

import { Refused } from "../../action/action.ts";
import { type Order, ORDER_RULES, type OrdersContract } from "../orders.ts";
import type { OrderStoreContract, SavedOrder } from "../store.ts";

export const publicPart = ({ id, status, amount, currency, jobId }: SavedOrder): Order => ({
  id,
  status,
  amount,
  currency,
  job: jobId,
});

// The input of an order after the owner took out what the buyer typed. The databases know this text too.
export const ERASED_INPUT = "{}";

// The input of an action that takes none.
const NO_INPUT = "null";

// The text to save. An input with no fields has a text of its own, or it would look erased.
export const textOfInput = (text: string): string => (text === ERASED_INPUT ? NO_INPUT : text);

const inputIn = (saved: string) => JSON.parse(saved === NO_INPUT ? ERASED_INPUT : saved);

const canStillPay = ({ status, checkoutSessionId }: SavedOrder): boolean =>
  status === "open" && checkoutSessionId !== null;

export const readPaid =
  (store: OrderStoreContract): OrdersContract["readPaid"] =>
  ({ name, input: schema }, id) =>
    Effect.gen(function* () {
      const order = Option.getOrNull(yield* store.find(id));

      if (order === null || order.action !== name || order.input === ERASED_INPUT) {
        return yield* Effect.fail(new Refused("not-found"));
      }

      const { reader } = ORDER_RULES[order.status];

      if (reader !== "input") {
        return yield* Effect.fail(
          reader === "not-paid"
            ? new Refused("not-paid", { payFor: canStillPay(order) ? id : null })
            : new Refused(reader),
        );
      }

      const input = yield* Schema.decodeUnknownEffect(schema)(inputIn(order.input)).pipe(
        Effect.orDie,
      );

      return { input, email: order.email };
    });
