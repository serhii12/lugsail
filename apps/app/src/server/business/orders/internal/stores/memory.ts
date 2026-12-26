import { Effect, Layer, Option } from "effect";

import type { PublicId } from "../../../../foundation/ids.ts";
import { OrderStore, type OrderStoreContract, type SavedOrder, TURN_MS } from "../../orders.ts";
import { sameOrder } from "../moves.ts";

interface Row {
  readonly order: SavedOrder;
  readonly requestKey: string;
  readonly askedAt: number | null;
}

type Rows = Map<PublicId, Row>;

const open =
  (rows: Rows): OrderStoreContract["open"] =>
  ({ requestKey, ...order }) =>
    Effect.suspend(() => {
      const earlier = [...rows.values()].find((row) => row.requestKey === requestKey)?.order;

      const saved = earlier ?? {
        ...order,
        status: "open",
        version: 1,
        checkoutSessionId: null,
        email: null,
      };

      if (earlier === undefined) {
        rows.set(order.id, { order: saved, requestKey, askedAt: null });
      }

      return sameOrder(Option.some(saved), order);
    });

const attach =
  (rows: Rows): OrderStoreContract["attach"] =>
  (id, checkoutSessionId) =>
    Effect.suspend(() => {
      const row = rows.get(id);

      if (row === undefined) {
        return Effect.die(new Error("There is no such order"));
      }

      const first = row.order.checkoutSessionId ?? checkoutSessionId;

      rows.set(id, { ...row, order: { ...row.order, checkoutSessionId: first } });

      return Effect.succeed(first);
    });

const mayAsk = ({ order, askedAt }: Row, now: number): boolean =>
  order.status === "open" &&
  order.checkoutSessionId !== null &&
  (askedAt === null || askedAt <= now - TURN_MS);

const takeTurn =
  (rows: Rows): OrderStoreContract["takeTurn"] =>
  (id, now) =>
    Effect.sync(() => {
      const row = rows.get(id);

      if (row === undefined || !mayAsk(row, now)) {
        return false;
      }

      rows.set(id, { ...row, askedAt: now });

      return true;
    });

const move =
  (rows: Rows): OrderStoreContract["move"] =>
  ({ id, version }, { status, email }) =>
    Effect.sync(() => {
      const row = rows.get(id);

      if (row?.order.version !== version) {
        return false;
      }

      const order = {
        ...row.order,
        status,
        version: version + 1,
        email: row.order.email ?? email,
      };

      rows.set(id, { ...row, order });

      return true;
    });

export const memoryOrderStore = (): Layer.Layer<OrderStore> => {
  const rows: Rows = new Map();

  return Layer.succeed(OrderStore)({
    open: open(rows),
    find: (id) => Effect.sync(() => Option.fromNullishOr(rows.get(id)?.order)),
    findBySession: (sessionId) =>
      Effect.sync(() =>
        Option.fromNullishOr(
          [...rows.values()].find(({ order }) => order.checkoutSessionId === sessionId)?.order,
        ),
      ),
    attach: attach(rows),
    takeTurn: takeTurn(rows),
    move: move(rows),
  });
};
