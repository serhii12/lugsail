import { Effect, Option, Schema } from "effect";

import { Refused } from "../../action/action.ts";
import type { Order, OrdersContract, OrderStoreContract, SavedOrder } from "../orders.ts";

export const publicPart = ({ id, status, amount, currency, jobId }: SavedOrder): Order => ({
  id,
  status,
  amount,
  currency,
  job: jobId,
});

export const readPaid =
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
