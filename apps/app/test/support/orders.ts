// A small product that exists only in tests: an order with no account, paid at another service.
import { Context, Effect, Layer, Schema } from "effect";

import { action, implement, Refused } from "../../src/server/business/action/action.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";

const Item = Schema.Struct({
  item: Schema.String.check(Schema.isMaxLength(20)),
  quantity: Schema.Int,
});

type Item = typeof Item.Type;

export const Order = Schema.Struct({
  id: PublicId,
  ...Item.fields,
  // Made with the order and never changed, so each try to charge it is the same request.
  chargeKey: Schema.String,
  // Null until the payment service answered.
  chargeId: Schema.NullOr(Schema.String),
});

export type Order = typeof Order.Type;

const actions = {
  placeOrder: action({
    name: "place_order",
    does: "Order an item and pay for it.",
    allowed: "anyone",
    once: true,
    input: Item,
    output: Schema.Struct({ id: PublicId, ...Item.fields }),
    refuses: ["idempotency-key-reused"],
  }),
};

export interface OrderStoreContract {
  // Makes one order for each key, also when the gate forgot the key.
  readonly place: (
    key: string,
    item: Item,
  ) => Effect.Effect<Order, Refused<"idempotency-key-reused">>;
  readonly saveCharge: (id: PublicId, chargeId: string) => Effect.Effect<void>;
  readonly count: Effect.Effect<number>;
}

export class OrderStore extends Context.Service<OrderStore, OrderStoreContract>()("OrderStore") {}

export class Payments extends Context.Service<
  Payments,
  { readonly charge: (key: string, item: Item) => Effect.Effect<string> }
>()("Payments") {}

export const { placeOrder } = implement(actions, {
  placeOrder: ({ idempotencyKey }, input) =>
    Effect.gen(function* () {
      const store = yield* OrderStore;
      const payments = yield* Payments;
      const order = yield* store.place(idempotencyKey, input);

      if (order.chargeId === null) {
        const { chargeKey, item, quantity } = order;

        yield* store.saveCharge(order.id, yield* payments.charge(chargeKey, { item, quantity }));
      }

      return order;
    }),
});

export const newOrder = (item: Item): Order => ({
  id: newPublicId(),
  item: item.item,
  quantity: item.quantity,
  chargeKey: crypto.randomUUID(),
  chargeId: null,
});

// The order of the first run with a key. None when the input was another one.
export const firstOrder = (
  order: Order | undefined,
): Effect.Effect<Order, Refused<"idempotency-key-reused">> =>
  order === undefined ? Effect.fail(new Refused("idempotency-key-reused")) : Effect.succeed(order);

export const memoryOrderStore = (): Layer.Layer<OrderStore> => {
  const orders = new Map<string, Order>();

  return Layer.succeed(OrderStore)({
    place: (key, item) =>
      Effect.suspend(() => {
        const order = orders.get(key) ?? newOrder(item);

        orders.set(key, order);

        return firstOrder(
          order.item === item.item && order.quantity === item.quantity ? order : undefined,
        );
      }),
    saveCharge: (id, chargeId) =>
      Effect.sync(() => {
        for (const [key, order] of orders) {
          if (order.id === id) {
            orders.set(key, { ...order, chargeId });
          }
        }
      }),
    count: Effect.sync(() => orders.size),
  });
};
