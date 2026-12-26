import { Effect, Layer } from "effect";

import {
  Payments,
  PaymentRequired,
  type PaymentsContract,
  type Sale,
} from "../../src/server/business/payments/payments.ts";
import { newPublicId, type PublicId } from "../../src/server/foundation/ids.ts";

// Sells like the real one, and `pay` takes the place of the buyer and Stripe.
export const memoryPayments = () => {
  const orders = new Map<string, Sale & { readonly id: PublicId }>();
  const paid = new Set<PublicId>();

  const settle: PaymentsContract["settle"] = (sale) =>
    Effect.suspend(() => {
      const { id } = orders.get(sale.requestKey) ?? { id: newPublicId() };

      orders.set(sale.requestKey, { ...sale, id });

      return paid.has(id)
        ? Effect.succeed({ id, receipt: null })
        : Effect.fail(
            new PaymentRequired({ ask: { pay: "checkout", id, payAt: `https://pay.test/${id}` } }),
          );
    });

  return {
    layer: Layer.succeed(Payments)({ settle }),
    orders: () => [...orders.values()],
    pay: (id: PublicId) => paid.add(id),
  };
};
