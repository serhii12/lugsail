import { Clock, Effect, Option, Redacted, Schema } from "effect";

import { JobWake, newJob } from "../../jobs/jobs.ts";
import { jobs, type OrdersContract, type StripePointer } from "../orders.ts";
import type { Shop } from "./sync.ts";

// As long as Stripe's own libraries accept.
const TOLERANCE_S = 300;

const encoder = new TextEncoder();

const hexOf = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

// Takes as long for a wrong first character as for a wrong last one.
const isSame = (one: string, other: string): boolean => {
  const [a, b] = [encoder.encode(one), encoder.encode(other)];
  let difference = a.length ^ b.length;

  for (const [index, byte] of a.entries()) {
    difference |= byte ^ (b[index] ?? 0);
  }

  return difference === 0;
};

const signatureOf = async (secret: string, time: string, body: Uint8Array): Promise<string> => {
  const start = encoder.encode(`${time}.`);
  const signed = new Uint8Array(start.length + body.length);

  signed.set(start);
  signed.set(body, start.length);

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  return hexOf(await crypto.subtle.sign("HMAC", key, signed));
};

// The header is a list such as t=1,v1=ab,v1=cd,v0=ef. Stripe adds entries of its own, and v0 is no proof.
const isSigned = async (
  { body, signature }: Parameters<OrdersContract["hear"]>[0],
  secret: string,
  now: number,
): Promise<boolean> => {
  const entries = signature.split(",").map((entry) => entry.split("=", 2));

  const valuesOf = (wanted: string) =>
    entries.flatMap(([name, value = ""]) => (name === wanted ? [value] : []));

  const [time = ""] = valuesOf("t");

  if (
    secret.trim() === "" ||
    !/^\d{1,12}$/u.test(time) ||
    Math.abs(now / 1_000 - Number(time)) > TOLERANCE_S
  ) {
    return false;
  }

  const expected = await signatureOf(secret, time, body);

  return valuesOf("v1").some((given) => isSame(expected, given));
};

const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, type: Schema.String })),
);

const objectOf = <A>(object: Schema.Codec<A, unknown>) =>
  Schema.fromJsonString(Schema.Struct({ data: Schema.Struct({ object }) }));

const decodeSession = Schema.decodeUnknownOption(objectOf(Schema.Struct({ id: Schema.String })));

const decodeOfPayment = Schema.decodeUnknownOption(
  objectOf(Schema.Struct({ payment_intent: Schema.NullOr(Schema.String) })),
);

type FindPointer = (body: string) => Option.Option<StripePointer | null>;

const toSession: FindPointer = (body) =>
  Option.map(decodeSession(body), ({ data }) => ({ kind: "checkout-session", id: data.object.id }));

// Null for a payment that was not made with a PaymentIntent, so not by us.
const toPayment: FindPointer = (body) =>
  Option.map(decodeOfPayment(body), ({ data: { object } }) =>
    object.payment_intent === null ? null : { kind: "payment-intent", id: object.payment_intent },
  );

// The list in docs/deploy.md must be the same.
export const STRIPE_EVENTS: ReadonlyMap<string, FindPointer> = new Map([
  ["checkout.session.completed", toSession],
  ["checkout.session.async_payment_succeeded", toSession],
  ["checkout.session.async_payment_failed", toSession],
  ["checkout.session.expired", toSession],
  ["refund.created", toPayment],
  ["refund.updated", toPayment],
  ["refund.failed", toPayment],
  ["charge.dispute.created", toPayment],
  ["charge.dispute.updated", toPayment],
  ["charge.dispute.closed", toPayment],
]);

// Never with the body in it: that holds the name and address of a buyer.
class UnreadableEvent extends Error {
  override readonly name = "UnreadableEvent";
}

const readEvent = (body: string) => {
  const event = Option.getOrNull(decodeEvent(body));
  const find = STRIPE_EVENTS.get(event?.type ?? "");

  if (event !== null && find === undefined) {
    return Effect.succeed(null);
  }

  const pointer = Option.getOrUndefined(find?.(body) ?? Option.none());

  // Signed by Stripe, so it is our reading that is wrong. Stripe shows it as failed, and sends it again.
  return event === null || pointer === undefined
    ? Effect.die(new UnreadableEvent("Stripe sent an event that we cannot read"))
    : Effect.succeed(pointer === null ? null : { id: event.id, pointer });
};

export const hear =
  ({ store, stripe }: Shop): OrdersContract["hear"] =>
  (delivery) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const secret = Redacted.value(stripe.webhookSecret);

      if (!(yield* Effect.promise(() => isSigned(delivery, secret, now)))) {
        return false;
      }

      const event = yield* readEvent(new TextDecoder().decode(delivery.body));

      if (event !== null) {
        yield* store.startSyncs([newJob(jobs.syncStripe, event.pointer, { cause: event.id, now })]);
        yield* JobWake.use((wake) => wake.soon);
      }

      return true;
    });
