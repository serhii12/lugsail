import { Data, Effect, Redacted, Schema } from "effect";

import { PublicId } from "../../../foundation/ids.ts";
import { type SavedOrder } from "../store.ts";
import { CheckoutSession, Dispute, paymentOf, type Reading, Refund } from "./moves.ts";
import { StripeUnreachable } from "./stripe-news.ts";

// What this file asks the network to send.
interface StripeRequest {
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly redirect: "manual";
  readonly signal: AbortSignal;
}

export interface StripeSettings {
  readonly secretKey: Redacted.Redacted;
  // The signing secret of the webhook endpoint.
  readonly webhookSecret: Redacted.Redacted;
  // https://api.stripe.com, or the fake one.
  readonly api: string;
  // Of this app, for the page where a buyer lands after paying.
  readonly origin: string;
  readonly fetcher: (url: string, init: StripeRequest) => Promise<Response>;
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

// For a right that the key does not have, the name says of what: checkout, refunds or disputes. Never the
// rest of the path, which can hold an ID.
const refusedWith = (status: number, body: string, path: string) =>
  Schema.decodeUnknownEffect(ErrorBody)(body).pipe(
    Effect.map(({ error }) => error.type),
    Effect.orElseSucceed(() => "unknown"),
    Effect.map((type) => (status === 403 ? (path.split("/")[0] ?? type) : type)),
    Effect.flatMap((type) => Effect.die(new StripeRefused(status, type))),
  );

const isBusy = (status: number): boolean => status >= 500 || [409, 424, 429].includes(status);

const unreachable = () => new StripeUnreachable();

// Stripe failed at the first try, and gives that same answer for as long as it keeps the key.
class SavedFailure extends Data.TaggedError("SavedFailure") {}

interface Question<A> {
  readonly path: string;
  readonly fields: ReadonlyArray<readonly [name: string, value: string]>;
  // Set for a POST. Stripe then does the work once for each key, for at least 24 hours.
  readonly idempotencyKey?: string;
  // The answer when Stripe does not know the thing. Without it, that is a defect.
  readonly missing?: A;
}

const ask = <A>(
  { secretKey, api, fetcher }: StripeSettings,
  answer: Schema.Codec<A, unknown>,
  { path, fields, idempotencyKey, missing }: Question<NoInfer<A>>,
): Effect.Effect<A, StripeUnreachable | SavedFailure> => {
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

  // The body in the same step, so that the time limit ends the connection also when the body stalls.
  const exchange = (signal: AbortSignal) =>
    send(signal).then((response) =>
      response.text().then((body) => ({
        ok: response.ok,
        status: response.status,
        isReplay: response.headers.get("idempotent-replayed") === "true",
        body,
      })),
    );

  return Effect.tryPromise({ try: exchange, catch: unreachable }).pipe(
    Effect.timeoutOrElse({ duration: TIMEOUT, orElse: () => Effect.fail(unreachable()) }),
    Effect.flatMap(
      ({ ok, status, isReplay, body }): Effect.Effect<A, StripeUnreachable | SavedFailure> => {
        if (ok) {
          return Effect.orDie(Schema.decodeUnknownEffect(Schema.fromJsonString(answer))(body));
        }

        if (status === 404 && missing !== undefined) {
          return Effect.succeed(missing);
        }

        if (isReplay) {
          return Effect.fail(new SavedFailure());
        }

        return isBusy(status) ? Effect.fail(unreachable()) : refusedWith(status, body, path);
      },
    ),
  );
};

const WITH_PAYMENT = ["expand[]", "payment_intent"] as const;

// Each click finds at most one more key that is spent, so a buyer gets past all of them.
const MAX_KEYS = 5;

// Sends only what the order holds, so that a second try is the same request. When the first key gives
// only a saved failure, the next one opens another session. Stripe may have made one before it broke,
// but nobody has its address, so it takes no money.
export const createSession = (
  settings: StripeSettings,
  order: SavedOrder,
  keyNumber = 1,
): Effect.Effect<CheckoutSession, StripeUnreachable> => {
  const { id, title, page, backTo, amount, currency } = order;

  return ask(settings, CheckoutSession, {
    path: "checkout/sessions",
    idempotencyKey: keyNumber === 1 ? `checkout/${id}` : `checkout/${id}/${keyNumber}`,
    fields: [
      ["mode", "payment"],
      ["client_reference_id", id],
      ["success_url", `${settings.origin}${page}`],
      ["cancel_url", `${settings.origin}${backTo}`],
      ["line_items[0][quantity]", "1"],
      ["line_items[0][price_data][currency]", currency],
      ["line_items[0][price_data][unit_amount]", String(amount)],
      ["line_items[0][price_data][product_data][name]", title],
      // Stripe copies neither to the other, and a person may search for either.
      ["metadata[order]", id],
      ["payment_intent_data[metadata][order]", id],
      WITH_PAYMENT,
    ],
  }).pipe(
    Effect.withSpan("stripe.createSession"),
    Effect.catchTag("SavedFailure", () =>
      keyNumber < MAX_KEYS
        ? createSession(settings, order, keyNumber + 1)
        : Effect.fail(unreachable()),
    ),
  );
};

// Closes a session that no buyer will see. Stripe closes it after a day anyway, so a failure is nothing.
export const expireSession = (settings: StripeSettings, sessionId: string): Effect.Effect<void> =>
  ask(settings, CheckoutSession, {
    path: `checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
    idempotencyKey: `expire/${sessionId}`,
    fields: [WITH_PAYMENT],
  }).pipe(Effect.exit, Effect.asVoid, Effect.withSpan("stripe.expireSession"));

const pageOf = <A>(item: Schema.Codec<A, unknown>) =>
  Schema.Struct({ data: Schema.Array(item), has_more: Schema.Boolean });

const RefundPage = pageOf(Refund);
const DisputePage = pageOf(Dispute);

const PAGE_SIZE = 100;

// Far above any real payment, and still read within the time of a request.
const MAX_PAGES = 10;

interface Found<A> {
  readonly items: ReadonlyArray<A>;
  readonly isWhole: boolean;
}

// Everything of one payment in a list of Stripe.
const readAll = <A extends { readonly id: string }>(
  settings: StripeSettings,
  page: Schema.Codec<{ readonly data: ReadonlyArray<A>; readonly has_more: boolean }, unknown>,
  { path, only }: { readonly path: string; readonly only: readonly [string, string] },
): Effect.Effect<Found<A>, StripeUnreachable | SavedFailure> =>
  Effect.gen(function* () {
    const items: A[] = [];

    for (let read = 0; read < MAX_PAGES; read += 1) {
      const last = items.at(-1);

      const { data, has_more: hasMore } = yield* ask(settings, page, {
        path,
        fields: [
          only,
          ["limit", String(PAGE_SIZE)],
          ...(last === undefined ? [] : [["starting_after", last.id] as const]),
        ],
      });

      items.push(...data);

      if (!hasMore) {
        return { items, isWhole: true };
      }
    }

    return { items, isWhole: false };
  });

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
      return { session, refunds: [], disputes: [], isWhole: true };
    }

    const [refunds, disputes] = yield* Effect.all(
      [
        readAll(settings, RefundPage, { path: "refunds", only: ["payment_intent", payment] }),
        readAll(settings, DisputePage, { path: "disputes", only: ["payment_intent", payment] }),
      ],
      { concurrency: 2 },
    );

    return {
      session,
      refunds: refunds.items,
      disputes: disputes.items,
      isWhole: refunds.isWhole && disputes.isWhole,
    };
  }).pipe(
    // Only an answer to a key is ever saved, and reading sends none.
    Effect.catchTag("SavedFailure", () => Effect.fail(unreachable())),
    Effect.withSpan("stripe.readSession"),
  );

const Named = Schema.Struct({ client_reference_id: Schema.NullOr(Schema.String) });

const NOBODY = { client_reference_id: null };

// The order that a session is for, or null. Reads no more, because the session may be of another shop.
export const orderNamedBy = (
  settings: StripeSettings,
  sessionId: string,
): Effect.Effect<PublicId | null, StripeUnreachable> =>
  ask(settings, Named, {
    path: `checkout/sessions/${encodeURIComponent(sessionId)}`,
    fields: [],
    missing: NOBODY,
  }).pipe(
    Effect.map(({ client_reference_id: name }) => (Schema.is(PublicId)(name) ? name : null)),
    Effect.catchTag("SavedFailure", () => Effect.fail(unreachable())),
    Effect.withSpan("stripe.orderNamedBy"),
  );

const ChangedPage = pageOf(
  Schema.Struct({
    id: Schema.String,
    status: Schema.NullOr(Schema.String),
    payment_intent: Schema.NullOr(Schema.String),
  }),
);

// The newest thousand that were made since then. An earlier run saw the ones before.
export const changedSince = (
  settings: StripeSettings,
  path: "refunds" | "disputes",
  since: number,
) =>
  readAll(settings, ChangedPage, {
    path,
    only: ["created[gte]", String(Math.floor(since / 1_000))],
  }).pipe(
    Effect.map(({ items }) => items),
    Effect.catchTag("SavedFailure", () => Effect.fail(unreachable())),
    Effect.withSpan("stripe.changedSince"),
  );
