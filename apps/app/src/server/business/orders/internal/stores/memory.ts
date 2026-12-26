import { Effect, Layer, Option } from "effect";

import type { PublicId } from "../../../../foundation/ids.ts";
import {
  type Move,
  ORDER_MOVES,
  OrderStore,
  type OrderStoreContract,
  type SavedOrder,
  TURN_MS,
} from "../../orders.ts";
import { sameOrder } from "../moves.ts";

interface Row {
  readonly order: SavedOrder;
  readonly requestKey: string;
  readonly paymentId: string | null;
  readonly askedAt: number | null;
  // The names, oldest first.
  readonly events: ReadonlyArray<string>;
}

export type Rows = Map<PublicId, Row>;

const refuse = (reason: string) => Effect.die(new Error(reason));

const isTaken = (rows: Rows, id: PublicId, holds: (row: Row) => boolean): boolean =>
  [...rows.values()].some((row) => row.order.id !== id && holds(row));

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
        rows.set(order.id, {
          order: saved,
          requestKey,
          paymentId: null,
          askedAt: null,
          events: [],
        });
      }

      return sameOrder(Option.some(saved), order);
    });

const attach =
  (rows: Rows): OrderStoreContract["attach"] =>
  (id, checkoutSessionId) =>
    Effect.suspend(() => {
      const row = rows.get(id);

      if (row === undefined) {
        return refuse("There is no such order");
      }

      if (row.order.checkoutSessionId !== null) {
        return Effect.succeed(row.order.checkoutSessionId);
      }

      if (isTaken(rows, id, ({ order }) => order.checkoutSessionId === checkoutSessionId)) {
        return refuse("Another order has this session");
      }

      rows.set(id, {
        ...row,
        order: { ...row.order, checkoutSessionId },
        events: [...row.events, "order.opened"],
      });

      return Effect.succeed(checkoutSessionId);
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

// What the constraints and triggers of the databases refuse.
const problemWith = (rows: Rows, { order, paymentId }: Row, move: Move): string | null => {
  const payment = paymentId ?? move.paymentId;

  if (move.status !== order.status && !ORDER_MOVES[order.status].includes(move.status)) {
    return "An order cannot make this move";
  }

  if (order.checkoutSessionId === null) {
    return "An order with no session stays open";
  }

  if ((move.status === "expired") !== (payment === null)) {
    return "Only an expired order has no payment";
  }

  return payment !== null && isTaken(rows, order.id, (row) => row.paymentId === payment)
    ? "Another order has this payment"
    : null;
};

const move =
  (rows: Rows): OrderStoreContract["move"] =>
  ({ id, version }, to) =>
    Effect.suspend(() => {
      const row = rows.get(id);

      if (row?.order.version !== version) {
        return Effect.succeed(false);
      }

      const problem = problemWith(rows, row, to);

      if (problem !== null) {
        return refuse(problem);
      }

      rows.set(id, {
        ...row,
        paymentId: row.paymentId ?? to.paymentId,
        order: {
          ...row.order,
          status: to.status,
          version: version + 1,
          email: row.order.email ?? to.email,
        },
        events: [...row.events, `order.${to.status}`],
      });

      return Effect.succeed(true);
    });

const confirm =
  (rows: Rows): OrderStoreContract["confirm"] =>
  ({ id, version }) =>
    Effect.sync(() => {
      const row = rows.get(id);

      if (row?.order.version !== version) {
        return false;
      }

      rows.set(id, { ...row, order: { ...row.order, version: version + 1 } });

      return true;
    });

export const memoryOrderStore = (rows: Rows = new Map()): Layer.Layer<OrderStore> =>
  Layer.succeed(OrderStore)({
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
    confirm: confirm(rows),
  });
