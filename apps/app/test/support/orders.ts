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
  // Made with the order and never changed, so two tries at once are one charge.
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
    output: Schema.Struct({ id: PublicId, ...Item.fields, receipt: Schema.String }),
    refuses: ["idempotency-key-reused"],
  }),
};

export interface OrderStoreContract {
  // Makes one order for each key, also when the gate forgot the key.
  readonly place: (
    key: string,
    item: Item,
  ) => Effect.Effect<Order, Refused<"idempotency-key-reused">>;
  // Notes that a charge is about to start. True for the first one only.
  readonly startCharge: (id: PublicId) => Effect.Effect<boolean>;
  readonly saveCharge: (id: PublicId, chargeId: string) => Effect.Effect<void>;
  readonly count: Effect.Effect<number>;
}

export class OrderStore extends Context.Service<OrderStore, OrderStoreContract>()("OrderStore") {}

export interface Paid extends Item {
  readonly orderId: PublicId;
}

export interface PaymentsContract {
  // Charges once for each key, for as long as the service keeps the key.
  readonly charge: (key: string, paid: Paid) => Effect.Effect<string>;
  // The charge of this order, or null. It must see a charge that was made just now. At Stripe, send the
  // order ID as `transfer_group` and list the charges by it, because its search runs behind.
  readonly find: (orderId: PublicId) => Effect.Effect<string | null>;
}

export class Payments extends Context.Service<Payments, PaymentsContract>()("Payments") {}

const pay = Effect.fnUntraced(function* ({ id, item, quantity, chargeKey, chargeId }: Order) {
  if (chargeId !== null) {
    return chargeId;
  }

  const store = yield* OrderStore;
  const payments = yield* Payments;

  // An earlier try may have been paid, and the service may have forgotten its key by now.
  const earlier = (yield* store.startCharge(id)) ? null : yield* payments.find(id);
  const paid = earlier ?? (yield* payments.charge(chargeKey, { orderId: id, item, quantity }));

  yield* store.saveCharge(id, paid);

  return paid;
});

export const { placeOrder } = implement(actions, {
  placeOrder: ({ idempotencyKey }, input) =>
    Effect.gen(function* () {
      const store = yield* OrderStore;
      const order = yield* store.place(idempotencyKey, input);

      return { ...order, receipt: yield* pay(order) };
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
  const started = new Set<PublicId>();

  return Layer.succeed(OrderStore)({
    place: (key, item) =>
      Effect.suspend(() => {
        const order = orders.get(key) ?? newOrder(item);

        orders.set(key, order);

        return firstOrder(
          order.item === item.item && order.quantity === item.quantity ? order : undefined,
        );
      }),
    startCharge: (id) =>
      Effect.sync(() => {
        const isFirst = !started.has(id);

        started.add(id);

        return isFirst;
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
