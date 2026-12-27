import { Effect, Layer, Option } from "effect";

import type { PublicId } from "../../../../foundation/ids.ts";
import {
  holdJob,
  type JobRows,
  releaseJob,
  startJob,
  startJobAgain,
} from "../../../jobs/start/memory.ts";
import { ORDER_MOVES, ORDER_RULES } from "../../orders.ts";
import { type Move, OrderStore, type OrderStoreContract, type SavedOrder } from "../../store.ts";
import { MAX_ADDRESSES, MAX_LINKS, MAX_UNSETTLED, TURN_MS } from "../kept.ts";
import { sameOrder } from "../kept.ts";
import { ERASED_INPUT } from "../saved.ts";

interface Row {
  readonly order: SavedOrder;
  readonly requestKey: string;
  readonly paymentId: string | null;
  readonly askedAt: number | null;
  readonly createdAt: number;
  readonly paidAt: number | null;
  readonly otherPayments: ReadonlyArray<string>;
  // The names, oldest first.
  readonly events: ReadonlyArray<string>;
}

export type Rows = Map<PublicId, Row>;

const refuse = (reason: string) => Effect.die(new Error(reason));

const isTaken = (rows: Rows, id: PublicId, holds: (row: Row) => boolean): boolean =>
  [...rows.values()].some((row) => row.order.id !== id && holds(row));

const open =
  (rows: Rows): OrderStoreContract["open"] =>
  ({ requestKey, ...order }, now) =>
    Effect.suspend(() => {
      const earlier = [...rows.values()].find((row) => row.requestKey === requestKey)?.order;

      const saved = earlier ?? {
        ...order,
        status: "open",
        version: 1,
        checkoutSessionId: null,
        email: null,
        jobId: null,
      };

      if (earlier === undefined) {
        rows.set(order.id, {
          order: saved,
          requestKey,
          paymentId: null,
          askedAt: null,
          createdAt: now,
          paidAt: null,
          otherPayments: [],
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

const lacksJob = ({ order }: Row, { status, job }: Move): boolean =>
  status === "paid" && order.jobId === null && job === null;

// What the constraints and triggers of the databases refuse.
const problemWith = (rows: Rows, row: Row, move: Move): string | null => {
  const { order, paymentId } = row;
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

  if (lacksJob(row, move)) {
    return "A paid order has started its job";
  }

  return payment !== null && isTaken(rows, order.id, (other) => other.paymentId === payment)
    ? "Another order has this payment"
    : null;
};

const moved = ({ order, paymentId, paidAt, ...row }: Row, to: Move, now: number): Row => ({
  ...row,
  paidAt: paidAt ?? (to.paymentId === null ? null : now),
  paymentId: paymentId ?? to.paymentId,
  order: {
    ...order,
    status: to.status,
    version: order.version + 1,
    email: paymentId === null && order.input !== ERASED_INPUT ? to.email : order.email,
    jobId: order.jobId ?? to.job?.id ?? null,
  },
  events: [...row.events, `order.${to.status}`],
});

const move =
  (rows: Rows, jobs: JobRows): OrderStoreContract["move"] =>
  ({ id, version }, to, now) =>
    Effect.suspend(() => {
      const row = rows.get(id);

      if (row?.order.version !== version) {
        return Effect.succeed(false);
      }

      const problem = problemWith(rows, row, to);

      if (problem !== null) {
        return refuse(problem);
      }

      rows.set(id, moved(row, to, now));

      if (row.order.jobId === null && to.job !== null) {
        startJob(jobs, to.job);
      } else if (row.order.jobId !== null) {
        (ORDER_RULES[to.status].job === "runs" ? releaseJob : holdJob)(jobs, row.order.jobId, now);
      }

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

const isPaidBy = ({ order }: Row, address: string): boolean =>
  order.status === "paid" &&
  order.email?.replaceAll(/[A-Z]/gu, (letter) => letter.toLowerCase()) === address;

const holdsPaid = ({ status, email }: SavedOrder, savedAddress: string): boolean =>
  status === "paid" && email === savedAddress;

const noteSecondPayment =
  (rows: Rows): OrderStoreContract["noteSecondPayment"] =>
  (id, paymentId) =>
    Effect.sync(() => {
      const row = rows.get(id);

      if (
        row === undefined ||
        row.paymentId === paymentId ||
        row.otherPayments.includes(paymentId)
      ) {
        return false;
      }

      rows.set(id, {
        ...row,
        order: { ...row.order, version: row.order.version + 1 },
        otherPayments: [...row.otherPayments, paymentId],
        events: [...row.events, "order.second_payment"],
      });

      return true;
    });

const takeUnsettled =
  (rows: Rows): OrderStoreContract["takeUnsettled"] =>
  (openedBefore, now) =>
    Effect.sync(() =>
      [...rows.values()]
        .flatMap((row) => {
          const { status, checkoutSessionId: session } = row.order;

          return status === "open" && row.createdAt < openedBefore && session !== null
            ? [{ row, session }]
            : [];
        })
        .toSorted((a, b) => (a.row.askedAt ?? 0) - (b.row.askedAt ?? 0))
        .slice(0, MAX_UNSETTLED)
        .map(({ row, session }) => {
          rows.set(row.order.id, { ...row, askedAt: now });

          return session;
        }),
    );

const purge =
  (rows: Rows): OrderStoreContract["purge"] =>
  (openedBefore) =>
    Effect.sync(() => {
      for (const [id, { order, createdAt }] of rows) {
        if (order.checkoutSessionId === null && createdAt < openedBefore) {
          rows.delete(id);
        }
      }
    });

export const memoryOrderStore = (
  rows: Rows = new Map(),
  jobs: JobRows = new Map(),
): Layer.Layer<OrderStore> =>
  Layer.succeed(OrderStore)({
    open: open(rows),
    find: (id) => Effect.sync(() => Option.fromNullishOr(rows.get(id)?.order)),
    findBySession: (sessionId) =>
      Effect.sync(() =>
        Option.fromNullishOr(
          [...rows.values()].find(({ order }) => order.checkoutSessionId === sessionId)?.order,
        ),
      ),
    findByPayment: (paymentId) =>
      Effect.sync(() =>
        Option.fromNullishOr([...rows.values()].find((row) => row.paymentId === paymentId)?.order),
      ),
    attach: attach(rows),
    takeTurn: takeTurn(rows),
    move: move(rows, jobs),
    confirm: confirm(rows),
    noteSecondPayment: noteSecondPayment(rows),
    paidPages: (address) =>
      Effect.sync(() =>
        [...rows.values()]
          .filter(({ order }) => holdsPaid(order, address))
          .toSorted((a, b) => (b.paidAt ?? 0) - (a.paidAt ?? 0))
          .slice(0, MAX_LINKS)
          .map(({ order }) => order.page),
      ),
    savedAddresses: (address) =>
      Effect.sync(() =>
        [
          ...new Set(
            [...rows.values()].flatMap((row) =>
              isPaidBy(row, address) && row.order.email !== null ? [row.order.email] : [],
            ),
          ),
        ].slice(0, MAX_ADDRESSES),
      ),
    startMail: (address, job) =>
      Effect.sync(() => {
        if ([...rows.values()].some(({ order }) => holdsPaid(order, address))) {
          startJob(jobs, job);
        }
      }),
    startJobs: (added) =>
      Effect.sync(() => {
        for (const { again, ...job } of added) {
          if (again === undefined) {
            startJob(jobs, job);
          } else {
            startJobAgain(jobs, job, again);
          }
        }
      }),
    takeUnsettled: takeUnsettled(rows),
    purge: purge(rows),
  });
