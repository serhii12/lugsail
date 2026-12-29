import { Effect, Layer, Option, Schema } from "effect";

import type { PublicId } from "../../../../foundation/ids.ts";
import { holdJob, releaseJob, startJob, startJobAgain } from "../../../jobs/start/d1.ts";
import { ORDER_RULES } from "../../orders.ts";
import { type Move, OrderStore, type OrderStoreContract, SavedOrder } from "../../store.ts";
import { MAX_ADDRESSES, MAX_LINKS, MAX_UNSETTLED, TURN_MS } from "../kept.ts";
import { sameOrder, sessionOf } from "../kept.ts";

const decodeOrders = Schema.decodeUnknownEffect(Schema.Array(SavedOrder));

const orderBy = (
  db: D1Database,
  column: "id" | "request_key" | "checkout_session_id" | "payment_id",
) =>
  db.prepare(
    `SELECT id, action, input, title, page, back_to AS backTo, amount, currency, status, version,
       checkout_session_id AS checkoutSessionId, email, makes, job_id AS jobId
     FROM orders WHERE ${column} = ?1`,
  );

const orderIn = (result: D1Result | undefined) =>
  decodeOrders(result?.results).pipe(
    Effect.map(([order]) => Option.fromNullishOr(order)),
    Effect.orDie,
  );

const open =
  (db: D1Database): OrderStoreContract["open"] =>
  ({ requestKey, ...order }, now) =>
    Effect.promise(() =>
      db.batch([
        db
          .prepare(
            `INSERT INTO orders
               (id, request_key, action, input, title, page, back_to, amount, currency, created_at,
                makes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) ON CONFLICT (request_key) DO NOTHING`,
          )
          .bind(
            order.id,
            requestKey,
            order.action,
            order.input,
            order.title,
            order.page,
            order.backTo,
            order.amount,
            order.currency,
            now,
            order.makes,
          ),
        orderBy(db, "request_key").bind(requestKey),
      ]),
    ).pipe(
      Effect.flatMap(([, found]) => orderIn(found)),
      Effect.flatMap((found) => sameOrder(found, order)),
      Effect.withSpan("d1.orders.open"),
    );

const attach =
  (db: D1Database): OrderStoreContract["attach"] =>
  (id, checkoutSessionId) =>
    Effect.promise(() =>
      db.batch([
        db
          .prepare(
            `UPDATE orders SET checkout_session_id = ?2
             WHERE id = ?1 AND checkout_session_id IS NULL`,
          )
          .bind(id, checkoutSessionId),
        db
          .prepare(
            `INSERT INTO order_events (order_id, version, name, details)
             SELECT id, version, 'order.opened', '{}' FROM orders WHERE id = ?1 AND changes() = 1`,
          )
          .bind(id),
        orderBy(db, "id").bind(id),
      ]),
    ).pipe(
      Effect.flatMap(([, , found]) => orderIn(found)),
      Effect.flatMap(sessionOf),
      Effect.withSpan("d1.orders.attach"),
    );

const takeTurn =
  (db: D1Database): OrderStoreContract["takeTurn"] =>
  (id, now) =>
    Effect.promise(() =>
      db
        .prepare(
          `UPDATE orders SET asked_at = ?2
           WHERE id = ?1 AND status = 'open' AND checkout_session_id IS NOT NULL
             AND (asked_at IS NULL OR asked_at <= ?3)`,
        )
        .bind(id, now, now - TURN_MS)
        .run(),
    ).pipe(
      Effect.map(({ meta }) => meta.changes === 1),
      Effect.withSpan("d1.orders.takeTurn"),
    );

// Asks for the status that the order has now, so it is also right for a try that lost to another
// one.
const jobAfter = (db: D1Database, id: PublicId, status: Move["status"], now: number) => {
  const ofOrder = {
    find: "SELECT job_id FROM orders WHERE id = ? AND status = ?",
    values: [id, status],
  };

  return ORDER_RULES[status].job === "runs" ? releaseJob(db, ofOrder, now) : holdJob(db, ofOrder);
};

const move =
  (db: D1Database): OrderStoreContract["move"] =>
  ({ id, version }, { status, paymentId, email, job }, now) =>
    Effect.promise(() =>
      db.batch([
        db
          .prepare(
            `UPDATE orders SET status = ?3, version = version + 1, email = CASE WHEN payment_id IS NULL AND input <> '{}' THEN ?5
                 ELSE email END,
               payment_id = coalesce(payment_id, ?4), job_id = coalesce(job_id, ?7),
               paid_at = coalesce(paid_at, CASE WHEN ?4 IS NULL THEN NULL ELSE ?6 END)
             WHERE id = ?1 AND version = ?2`,
          )
          .bind(id, version, status, paymentId, email, now, job?.id ?? null),
        db
          .prepare(
            `INSERT INTO order_events (order_id, version, name, details)
             SELECT id, version, 'order.' || status, json_object('paymentId', payment_id)
             FROM orders WHERE id = ?1 AND changes() = 1`,
          )
          .bind(id),
        // The ID is new for each try, so only the try that moved the order finds its row.
        ...(job === null
          ? []
          : startJob(db, job, {
              find: "SELECT 1 FROM orders WHERE id = ? AND job_id = ?",
              values: [id, job.id],
            })),
        ...jobAfter(db, id, status, now),
      ]),
    ).pipe(
      Effect.map(([moved]) => moved?.meta.changes === 1),
      Effect.withSpan("d1.orders.move"),
    );

const confirm =
  (db: D1Database): OrderStoreContract["confirm"] =>
  ({ id, version }) =>
    Effect.promise(() =>
      db
        .prepare("UPDATE orders SET version = version + 1 WHERE id = ?1 AND version = ?2")
        .bind(id, version)
        .run(),
    ).pipe(
      Effect.map(({ meta }) => meta.changes === 1),
      Effect.withSpan("d1.orders.confirm"),
    );

const noteSecondPayment =
  (db: D1Database): OrderStoreContract["noteSecondPayment"] =>
  (id, paymentId) =>
    Effect.promise(() =>
      db.batch([
        db
          .prepare(
            `UPDATE orders SET version = version + 1
             WHERE id = ?1 AND payment_id IS NOT ?2 AND NOT EXISTS (
               SELECT 1 FROM order_events WHERE order_id = ?1 AND name = 'order.second_payment'
                 AND details ->> 'paymentId' = ?2)`,
          )
          .bind(id, paymentId),
        db
          .prepare(
            `INSERT INTO order_events (order_id, version, name, details)
             SELECT id, version, 'order.second_payment', json_object('paymentId', ?2)
             FROM orders WHERE id = ?1 AND changes() = 1`,
          )
          .bind(id, paymentId),
      ]),
    ).pipe(
      Effect.map(([noted]) => noted?.meta.changes === 1),
      Effect.withSpan("d1.orders.noteSecondPayment"),
    );

const startJobs =
  (db: D1Database): OrderStoreContract["startJobs"] =>
  (jobs) =>
    // D1 refuses an empty batch.
    jobs.length === 0
      ? Effect.void
      : Effect.promise(() =>
          db.batch(
            jobs.flatMap(({ again, ...job }) =>
              again === undefined
                ? startJob(db, job, { find: "SELECT 1", values: [] })
                : startJobAgain(db, job, again),
            ),
          ),
        ).pipe(Effect.asVoid, Effect.withSpan("d1.orders.startJobs"));

const startMail =
  (db: D1Database): OrderStoreContract["startMail"] =>
  (address, job) =>
    Effect.promise(() =>
      db.batch([
        ...startJob(db, job, {
          find: `SELECT 1 FROM orders
                 WHERE status = 'paid' AND lower(email) = lower(?) AND email = ?`,
          values: [address, address],
        }),
      ]),
    ).pipe(Effect.asVoid, Effect.withSpan("d1.orders.startMail"));

const decodeAddresses = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ email: Schema.String })),
);

const savedAddresses =
  (db: D1Database): OrderStoreContract["savedAddresses"] =>
  (address) =>
    Effect.promise(() =>
      db
        .prepare(
          `SELECT DISTINCT email FROM orders WHERE status = 'paid' AND lower(email) = ?1
           ORDER BY email LIMIT ?2`,
        )
        .bind(address, MAX_ADDRESSES)
        .all(),
    ).pipe(
      Effect.flatMap(({ results }) => decodeAddresses(results)),
      Effect.map((rows) => rows.map(({ email }) => email)),
      Effect.orDie,
      Effect.withSpan("d1.orders.savedAddresses"),
    );

const decodePages = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ page: Schema.String })),
);

const paidPages =
  (db: D1Database): OrderStoreContract["paidPages"] =>
  (address) =>
    Effect.promise(() =>
      db
        .prepare(
          `SELECT page FROM orders WHERE status = 'paid' AND lower(email) = lower(?1) AND email = ?1
           ORDER BY paid_at DESC LIMIT ?2`,
        )
        .bind(address, MAX_LINKS)
        .all(),
    ).pipe(
      Effect.flatMap(({ results }) => decodePages(results)),
      Effect.map((rows) => rows.map(({ page }) => page)),
      Effect.orDie,
      Effect.withSpan("d1.orders.paidPages"),
    );

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: Schema.String })),
);

const takeUnsettled =
  (db: D1Database): OrderStoreContract["takeUnsettled"] =>
  (openedBefore, now) =>
    Effect.promise(() =>
      db
        .prepare(
          `UPDATE orders SET asked_at = ?2 WHERE id IN (
             SELECT id FROM orders
             WHERE status = 'open' AND created_at < ?1 AND checkout_session_id IS NOT NULL
             ORDER BY asked_at NULLS FIRST LIMIT ?3)
           RETURNING checkout_session_id AS session`,
        )
        .bind(openedBefore, now, MAX_UNSETTLED)
        .all(),
    ).pipe(
      Effect.flatMap(({ results }) => decodeSessions(results)),
      Effect.map((rows) => rows.map(({ session }) => session)),
      Effect.orDie,
      Effect.withSpan("d1.orders.takeUnsettled"),
    );

export const d1OrderStore = (db: D1Database): Layer.Layer<OrderStore> =>
  Layer.succeed(OrderStore)({
    open: open(db),
    find: (id) =>
      Effect.promise(() => orderBy(db, "id").bind(id).all()).pipe(
        Effect.flatMap(orderIn),
        Effect.withSpan("d1.orders.find"),
      ),
    findBySession: (sessionId) =>
      Effect.promise(() => orderBy(db, "checkout_session_id").bind(sessionId).all()).pipe(
        Effect.flatMap(orderIn),
        Effect.withSpan("d1.orders.findBySession"),
      ),
    findByPayment: (paymentId) =>
      Effect.promise(() => orderBy(db, "payment_id").bind(paymentId).all()).pipe(
        Effect.flatMap(orderIn),
        Effect.withSpan("d1.orders.findByPayment"),
      ),
    attach: attach(db),
    takeTurn: takeTurn(db),
    move: move(db),
    confirm: confirm(db),
    noteSecondPayment: noteSecondPayment(db),
    paidPages: paidPages(db),
    savedAddresses: savedAddresses(db),
    startMail: startMail(db),
    startJobs: startJobs(db),
    takeUnsettled: takeUnsettled(db),
    purge: (openedBefore) =>
      Effect.promise(() =>
        db
          .prepare(
            `DELETE FROM orders
             WHERE status = 'open' AND created_at < ?1 AND checkout_session_id IS NULL`,
          )
          .bind(openedBefore)
          .run(),
      ).pipe(Effect.asVoid, Effect.withSpan("d1.orders.purge")),
  });
