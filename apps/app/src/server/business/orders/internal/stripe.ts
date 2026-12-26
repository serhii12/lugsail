import { Effect, Redacted, Schema } from "effect";

import { type SavedOrder, StripeUnreachable } from "../orders.ts";
import { CheckoutSession, Dispute, paymentOf, type Reading, Refund } from "./moves.ts";

export interface StripeSettings {
  readonly secretKey: Redacted.Redacted;
  // https://api.stripe.com, or the fake one.
  readonly api: string;
  // Of this app, for the page where a buyer lands after paying.
  readonly origin: string;
  readonly fetcher: (url: string, init: RequestInit) => Promise<Response>;
}

// Each version may change a field that decides whether an order is paid.
export const STRIPE_VERSION = "2026-12-16.endive";

// Less than the time of a request, so that there is time left to answer.
const TIMEOUT = "8 seconds";

const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      type: Schema.Literals([
        "api_error",
        "card_error",
        "idempotency_error",
        "invalid_request_error",
      ]),
    }),
  }),
);

// The log keeps the name and drops the message, so the reason is in the name.
class StripeRefused extends Error {
  constructor(status: number, type: string) {
    super("Stripe refused the request");
    this.name = `StripeRefused/${status}/${type}`;
  }
}

const refusedWith = (status: number, body: string) =>
  Schema.decodeUnknownEffect(ErrorBody)(body).pipe(
    Effect.map(({ error }) => error.type),
    Effect.orElseSucceed(() => "unknown"),
    Effect.flatMap((type) => Effect.die(new StripeRefused(status, type))),
  );

const isBusy = (status: number): boolean => status >= 500 || [409, 424, 429].includes(status);

const unreachable = () => new StripeUnreachable();

interface Question {
  readonly path: string;
  readonly fields: ReadonlyArray<readonly [name: string, value: string]>;
  // Set for a POST. Stripe then does the work once for each key, for at least 24 hours.
  readonly idempotencyKey?: string;
}

const ask = <A>(
  { secretKey, api, fetcher }: StripeSettings,
  answer: Schema.Codec<A, unknown>,
  { path, fields, idempotencyKey }: Question,
): Effect.Effect<A, StripeUnreachable> => {
  const form = new URLSearchParams(fields.map(([name, value]) => [name, value]));
  const url = `${api}/v1/${path}`;

  const headers = {
    authorization: `Bearer ${Redacted.value(secretKey)}`,
    "stripe-version": STRIPE_VERSION,
  };

  const send = (signal: AbortSignal): Promise<Response> =>
    idempotencyKey === undefined
      ? fetcher(`${url}?${form}`, { method: "GET", headers, redirect: "manual", signal })
      : fetcher(url, {
          method: "POST",
          headers: {
            ...headers,
            "content-type": "application/x-www-form-urlencoded",
            "idempotency-key": idempotencyKey,
          },
          body: form.toString(),
          redirect: "manual",
          signal,
        });

  return Effect.tryPromise({ try: send, catch: unreachable }).pipe(
    // Under the same time limit, because the connection can break in the middle of the body.
    Effect.flatMap((response) =>
      Effect.tryPromise({ try: () => response.text(), catch: unreachable }).pipe(
        Effect.map((body) => ({ ok: response.ok, status: response.status, body })),
      ),
    ),
    Effect.timeoutOrElse({ duration: TIMEOUT, orElse: () => Effect.fail(unreachable()) }),
    Effect.flatMap(({ ok, status, body }) => {
      if (ok) {
        return Effect.orDie(Schema.decodeUnknownEffect(Schema.fromJsonString(answer))(body));
      }

      return isBusy(status) ? Effect.fail(unreachable()) : refusedWith(status, body);
    }),
  );
};

const WITH_PAYMENT = ["expand[]", "payment_intent"] as const;

// Sends only what the order holds, so that a second try is the same request.
export const createSession = (
  settings: StripeSettings,
  { id, title, page, amount, currency }: SavedOrder,
): Effect.Effect<CheckoutSession, StripeUnreachable> =>
  ask(settings, CheckoutSession, {
    path: "checkout/sessions",
    idempotencyKey: `checkout/${id}`,
    fields: [
      ["mode", "payment"],
      ["client_reference_id", id],
      ["success_url", `${settings.origin}${page}`],
      ["line_items[0][quantity]", "1"],
      ["line_items[0][price_data][currency]", currency],
      ["line_items[0][price_data][unit_amount]", String(amount)],
      ["line_items[0][price_data][product_data][name]", title],
      ["payment_intent_data[metadata][order]", id],
      WITH_PAYMENT,
    ],
  }).pipe(Effect.withSpan("stripe.createSession"));

// A list that goes on is a defect: to count only its first page could leave a refunded order open.
const allOf = <A>(item: Schema.Codec<A, unknown>) =>
  Schema.Struct({ data: Schema.Array(item), has_more: Schema.Literal(false) });

const Refunds = allOf(Refund);
const Disputes = allOf(Dispute);

// Everything that decides the status of an order, as Stripe has it now.
export const readSession = (
  settings: StripeSettings,
  sessionId: string,
): Effect.Effect<Reading, StripeUnreachable> =>
  Effect.gen(function* () {
    const session = yield* ask(settings, CheckoutSession, {
      path: `checkout/sessions/${encodeURIComponent(sessionId)}`,
      fields: [WITH_PAYMENT],
    });

    const payment = paymentOf(session);

    if (payment === null) {
      return { session, refunds: [], disputes: [] };
    }

    const fields = [
      ["payment_intent", payment],
      ["limit", "100"],
    ] as const;

    const [refunds, disputes] = yield* Effect.all(
      [
        ask(settings, Refunds, { path: "refunds", fields }),
        ask(settings, Disputes, { path: "disputes", fields }),
      ],
      { concurrency: 2 },
    );

    return { session, refunds: refunds.data, disputes: disputes.data };
  }).pipe(Effect.withSpan("stripe.readSession"));
