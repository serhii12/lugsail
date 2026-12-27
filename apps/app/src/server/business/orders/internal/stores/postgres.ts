import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { Statement } from "effect/sql/Statement";

import { oneStep, timestamp } from "../../../../foundation/postgres.ts";
import { startJob } from "../../../jobs/start/postgres.ts";
import { OrderStore, type OrderStoreContract, SavedOrder, TURN_MS } from "../../orders.ts";
import { sameOrder, sessionOf } from "../moves.ts";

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

// Runs one step, and gives the rows of its last statement.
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

const move =
  (sql: SqlClient): OrderStoreContract["move"] =>
  ({ id, version }, { status, paymentId, email, job }, now) =>
    run(sql, "move", [
      sql`WITH moved AS (
            UPDATE orders SET status = ${status}, version = version + 1,
              email = coalesce(email, ${email}),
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
    ]).pipe(Effect.map(([moved = []]) => moved.length === 1));

const confirm =
  (sql: SqlClient): OrderStoreContract["confirm"] =>
  ({ id, version }) =>
    step(sql, "confirm", [
      sql`UPDATE orders SET version = version + 1
          WHERE id = ${id} AND version = ${version} RETURNING id`,
    ]).pipe(Effect.map((rows) => rows.length === 1));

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
    attach: attach(sql),
    takeTurn: takeTurn(sql),
    move: move(sql),
    confirm: confirm(sql),
  })),
);
