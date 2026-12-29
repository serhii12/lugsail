import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import type { PublicId } from "../../../../foundation/ids.ts";
import { oneStep, timestamp } from "../../../../foundation/postgres.ts";
import {
  holdJob,
  releaseJob,
  startJob,
  startJobAgain,
  startJobAlone,
} from "../../../jobs/start/postgres.ts";
import { ORDER_RULES } from "../../orders.ts";
import { type Move, OrderStore, type OrderStoreContract, SavedOrder } from "../../store.ts";
import { MAX_ADDRESSES, MAX_LINKS, MAX_UNSETTLED, TURN_MS } from "../kept.ts";
import { sameOrder, sessionOf } from "../kept.ts";

const decodeOrders = Schema.decodeUnknownEffect(Schema.Array(SavedOrder));

const orderIn = (rows: ReadonlyArray<object>) =>
  decodeOrders(rows).pipe(
    Effect.map(([order]) => Option.fromNullishOr(order)),
    Effect.orDie,
  );

const orders = (sql: SqlClient) =>
  sql`SELECT id, action, input, title, page, back_to AS "backTo", amount, currency, status, version,
        checkout_session_id AS "checkoutSessionId", email, makes, job_id AS "jobId"
      FROM orders`;

const run = (sql: SqlClient, name: string, statements: ReadonlyArray<Statement<object>>) =>
  oneStep(sql, statements).pipe(Effect.orDie, Effect.withSpan(`postgres.orders.${name}`));

const step = (...asked: Parameters<typeof run>) =>
  run(...asked).pipe(Effect.map((results) => results.at(-1) ?? []));

const open =
  (sql: SqlClient): OrderStoreContract["open"] =>
  ({ requestKey, ...order }, now) =>
    step(sql, "open", [
      sql`INSERT INTO orders
            (id, request_key, action, input, title, page, back_to, amount, currency, created_at,
             makes)
          VALUES (${order.id}, ${requestKey}, ${order.action}, ${order.input}, ${order.title},
                  ${order.page}, ${order.backTo}, ${order.amount}, ${order.currency}, ${timestamp(now)},
                  ${order.makes})
          ON CONFLICT (request_key) DO NOTHING`,
      // Apart, so that it sees the order of another call that the insert waited for.
      sql`${orders(sql)} WHERE request_key = ${requestKey}`,
    ]).pipe(
      Effect.flatMap(orderIn),
      Effect.flatMap((found) => sameOrder(found, order)),
    );

const attach =
  (sql: SqlClient): OrderStoreContract["attach"] =>
  (id, checkoutSessionId) =>
    step(sql, "attach", [
      sql`WITH attached AS (
            UPDATE orders SET checkout_session_id = ${checkoutSessionId}
            WHERE id = ${id} AND checkout_session_id IS NULL RETURNING id, version)
          INSERT INTO order_events (order_id, version, name, details)
          SELECT id, version, 'order.opened', '{}' FROM attached`,
      sql`${orders(sql)} WHERE id = ${id}`,
    ]).pipe(Effect.flatMap(orderIn), Effect.flatMap(sessionOf));

const takeTurn =
  (sql: SqlClient): OrderStoreContract["takeTurn"] =>
  (id, now) =>
    step(sql, "takeTurn", [
      sql`UPDATE orders SET asked_at = ${timestamp(now)}
          WHERE id = ${id} AND status = 'open' AND checkout_session_id IS NOT NULL
            AND (asked_at IS NULL OR asked_at <= ${timestamp(now - TURN_MS)})
          RETURNING id`,
    ]).pipe(Effect.map((rows) => rows.length === 1));

// Also right for a try that lost to another one: the lock makes it wait and read the order again.
// It takes the order before the job, as the move itself does.
const jobAfter = (sql: SqlClient, id: PublicId, status: Move["status"], now: number) => {
  const ofOrder = sql`SELECT job_id FROM orders WHERE id = ${id} AND status = ${status}
    FOR NO KEY UPDATE`;

  return ORDER_RULES[status].job === "runs" ? releaseJob(sql, ofOrder, now) : holdJob(sql, ofOrder);
};

const move =
  (sql: SqlClient): OrderStoreContract["move"] =>
  ({ id, version }, { status, paymentId, email, job }, now) =>
    run(sql, "move", [
      sql`WITH moved AS (
            UPDATE orders SET status = ${status}, version = version + 1,
              email = CASE WHEN payment_id IS NULL AND input <> '{}' THEN ${email} ELSE email END,
              payment_id = coalesce(payment_id, ${paymentId}),
              job_id = coalesce(job_id, ${job?.id ?? null}),
              paid_at = coalesce(paid_at, ${paymentId === null ? null : timestamp(now)})
            WHERE id = ${id} AND version = ${version}
            RETURNING id, version, status, payment_id)
          INSERT INTO order_events (order_id, version, name, details)
          SELECT id, version, 'order.' || status, jsonb_build_object('paymentId', payment_id)
          FROM moved RETURNING id`,
      // The ID is new for each try, so only the try that moved the order finds its row.
      ...(job === null
        ? []
        : [startJob(sql, job, sql`SELECT 1 FROM orders WHERE id = ${id} AND job_id = ${job.id}`)]),
      ...jobAfter(sql, id, status, now),
    ]).pipe(Effect.map(([moved = []]) => moved.length === 1));

const confirm =
  (sql: SqlClient): OrderStoreContract["confirm"] =>
  ({ id, version }) =>
    step(sql, "confirm", [
      sql`UPDATE orders SET version = version + 1
          WHERE id = ${id} AND version = ${version} RETURNING id`,
    ]).pipe(Effect.map((rows) => rows.length === 1));

const noteSecondPayment =
  (sql: SqlClient): OrderStoreContract["noteSecondPayment"] =>
  (id, paymentId) =>
    step(sql, "noteSecondPayment", [
      // Apart, so that the next statement sees the event of another call that this one waited for.
      sql`SELECT 1 FROM orders WHERE id = ${id} FOR NO KEY UPDATE`,
      sql`WITH noted AS (
            UPDATE orders SET version = version + 1
            WHERE id = ${id} AND payment_id IS DISTINCT FROM ${paymentId} AND NOT EXISTS (
              SELECT 1 FROM order_events WHERE order_id = ${id} AND name = 'order.second_payment'
                AND details ->> 'paymentId' = ${paymentId})
            RETURNING id, version)
          INSERT INTO order_events (order_id, version, name, details)
          SELECT id, version, 'order.second_payment',
            jsonb_build_object('paymentId', ${paymentId}::text)
          FROM noted RETURNING id`,
    ]).pipe(Effect.map((rows) => rows.length === 1));

const decodeAddresses = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ email: Schema.String })),
);

const savedAddresses =
  (sql: SqlClient): OrderStoreContract["savedAddresses"] =>
  (address) =>
    step(sql, "savedAddresses", [
      sql`SELECT DISTINCT email FROM orders
          WHERE status = 'paid' AND lower(email COLLATE "C") = ${address}
          ORDER BY email LIMIT ${MAX_ADDRESSES}`,
    ]).pipe(
      Effect.flatMap(decodeAddresses),
      Effect.map((rows) => rows.map(({ email }) => email)),
      Effect.orDie,
    );

const startMail =
  (sql: SqlClient): OrderStoreContract["startMail"] =>
  (address, job) =>
    run(sql, "startMail", [
      // An erase and this wait for each other. So the job is not added after the erase, and the
      // owner who then deletes the jobs of the address finds it.
      startJob(
        sql,
        job,
        sql`SELECT 1 FROM orders
            WHERE status = 'paid' AND lower(email COLLATE "C") = lower(${address} COLLATE "C") AND email = ${address}
            LIMIT 1 FOR SHARE`,
      ),
    ]).pipe(Effect.asVoid);

const decodePages = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ page: Schema.String })),
);

const paidPages =
  (sql: SqlClient): OrderStoreContract["paidPages"] =>
  (address) =>
    step(sql, "paidPages", [
      sql`SELECT page FROM orders WHERE status = 'paid' AND lower(email COLLATE "C") = lower(${address} COLLATE "C") AND email = ${address}
          ORDER BY paid_at DESC LIMIT ${MAX_LINKS}`,
    ]).pipe(
      Effect.flatMap(decodePages),
      Effect.map((rows) => rows.map(({ page }) => page)),
      Effect.orDie,
    );

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: Schema.String })),
);

const takeUnsettled =
  (sql: SqlClient): OrderStoreContract["takeUnsettled"] =>
  (openedBefore, now) =>
    step(sql, "takeUnsettled", [
      sql`UPDATE orders SET asked_at = ${timestamp(now)} WHERE id IN (
            SELECT id FROM orders
            WHERE status = 'open' AND created_at < ${timestamp(openedBefore)}
              AND checkout_session_id IS NOT NULL
            ORDER BY asked_at NULLS FIRST LIMIT ${MAX_UNSETTLED})
          RETURNING checkout_session_id AS session`,
    ]).pipe(
      Effect.flatMap(decodeSessions),
      Effect.map((rows) => rows.map(({ session }) => session)),
      Effect.orDie,
    );

export const postgresOrderStore: Layer.Layer<OrderStore, never, SqlClient> = Layer.effect(
  OrderStore,
)(
  Effect.map(SqlClient, (sql) => ({
    open: open(sql),
    find: (id) =>
      step(sql, "find", [sql`${orders(sql)} WHERE id = ${id}`]).pipe(Effect.flatMap(orderIn)),
    findBySession: (sessionId) =>
      step(sql, "findBySession", [
        sql`${orders(sql)} WHERE checkout_session_id = ${sessionId}`,
      ]).pipe(Effect.flatMap(orderIn)),
    findByPayment: (paymentId) =>
      step(sql, "findByPayment", [sql`${orders(sql)} WHERE payment_id = ${paymentId}`]).pipe(
        Effect.flatMap(orderIn),
      ),
    attach: attach(sql),
    takeTurn: takeTurn(sql),
    move: move(sql),
    confirm: confirm(sql),
    noteSecondPayment: noteSecondPayment(sql),
    paidPages: paidPages(sql),
    savedAddresses: savedAddresses(sql),
    startMail: startMail(sql),
    startJobs: (jobs) =>
      run(
        sql,
        "startJobs",
        jobs.flatMap(({ again, ...job }) =>
          again === undefined
            ? [startJob(sql, job, sql`SELECT 1`)]
            : startJobAgain(sql, job, again),
        ),
      ).pipe(Effect.asVoid),
    startAlone: (job, series) =>
      step(sql, "startAlone", startJobAlone(sql, job, series)).pipe(
        Effect.map((rows) => rows.length > 0),
      ),
    takeUnsettled: takeUnsettled(sql),
    purge: (openedBefore) =>
      step(sql, "purge", [
        sql`DELETE FROM orders
            WHERE status = 'open' AND created_at < ${timestamp(openedBefore)}
              AND checkout_session_id IS NULL`,
      ]).pipe(Effect.asVoid),
  })),
);
