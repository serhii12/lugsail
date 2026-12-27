import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";

import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { noWake } from "../../src/server/app/jobs.ts";
import { type Email, emailLayer } from "../../src/server/business/email/email.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import type { JobRows } from "../../src/server/business/jobs/internal/stores/memory.ts";
import { type JobWake, type ReadyJob, runDueJobs } from "../../src/server/business/jobs/jobs.ts";
import { STRIPE_EVENTS } from "../../src/server/business/orders/internal/webhook.ts";
import { type Orders, OrderStore } from "../../src/server/business/orders/orders.ts";
import { orderJobs, ordersWithoutPayments } from "../../src/server/business/orders/ready.ts";
import { signEvent } from "../../src/server/e2e/sign-event.ts";
import { recordSpans } from "../contracts/tracing.ts";
import { BUDGET } from "../support/jobs.ts";
import { captureEvents } from "../support/logs.ts";
import { memoryShop } from "../support/memory-shop.ts";
import { openPurchases } from "../support/purchases.ts";
import { type ShopParts, STRIPE_ENV } from "../support/shop.ts";

const NOW = 1_798_243_200_000;
const SECOND = 1_000;

const BODY = '{"id":"evt_1","type":"checkout.session.completed","data":{"object":{"id":"cs_1"}}}';

// Made with openssl, not with our code: printf '%s' '1798243200.<body>' | openssl dgst -sha256 -hmac <secret>
const V1 = "17ed011b7baa913e14a4e6c4bf01dcb98dc08c71ae9df08604d5bc334134fcf3";
const WRONG = V1.replace("1", "2");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const setup = (parts: Partial<ShopParts> = {}) => {
  const jobs: JobRows = new Map();
  const stores = memoryShop(new Map(), jobs);
  const shop = openPurchases({ stores, keys: memoryIdempotencyStore(), ...parts });

  const send = async (signature: string | null, body = BODY) => {
    const response = await shop.post(
      body,
      signature === null ? {} : { "stripe-signature": signature },
    );

    return { status: response.status, body: await response.text() };
  };

  return { ...shop, stores, send, asked: () => [...jobs.values()].map(({ cause }) => cause) };
};

const HEARD = { status: 200, body: "" };
const REFUSED = { status: 400, body: "" };

describe("the signature of Stripe", () => {
  it.each([
    ["alone", `t=1798243200,v1=${V1}`],
    ["after one of an older secret", `t=1798243200,v1=${WRONG},v1=${V1}`],
    ["among entries that we do not know", `v0=${WRONG},x=1,v1=${V1},payload,t=1798243200,v2=${V1}`],
  ])("counts %s", async (_case, signature) => {
    const { asked, send } = setup();

    expect(await send(signature)).toEqual(HEARD);
    expect(asked()).toEqual(["evt_1"]);
  });

  it.each<[string, string | null, string?]>([
    ["no header", null],
    ["an empty header", ""],
    ["no time", `v1=${V1}`],
    ["another time", `t=1798243201,v1=${V1}`],
    ["only the scheme for tests", `t=1798243200,v0=${V1}`],
    ["a wrong signature", `t=1798243200,v1=${WRONG}`],
    ["the start of the right one", `t=1798243200,v1=${V1.slice(0, 20)}`],
    ["a body that says the same in other bytes", `t=1798243200,v1=${V1}`, `${BODY} `],
  ])("is refused with %s, and nothing is saved", async (_case, signature, body) => {
    const { asked, send } = setup();

    expect(await send(signature, body)).toEqual(REFUSED);
    expect(asked()).toEqual([]);
  });

  it.each([
    [-301, REFUSED],
    [-300, HEARD],
    [300, HEARD],
    [301, REFUSED],
  ])("holds for five minutes: after %i seconds", async (seconds, answer) => {
    const { send } = setup();

    vi.setSystemTime(NOW + seconds * SECOND);
    expect(await send(`t=1798243200,v1=${V1}`)).toEqual(answer);
  });

  it("is never good when the app has no secret", async () => {
    const { asked, post } = setup();
    const signature = await signEvent(" ", BODY);
    const headers = { "stripe-signature": signature };

    expect((await post(BODY, headers, { ...STRIPE_ENV, STRIPE_WEBHOOK_SECRET: " " })).status).toBe(
      400,
    );
    expect(asked()).toEqual([]);
  });
});

const signed = async (body: string) =>
  [await signEvent(STRIPE_ENV.STRIPE_WEBHOOK_SECRET, body), body] as const;

const event = (type: string, object: Readonly<Record<string, string | null>>) =>
  JSON.stringify({ id: "evt_1", type, data: { object } });

const ofSize = (size: number) => event("customer.created", { text: "x".repeat(size) });

describe("the webhook of Stripe", () => {
  it.each([
    ["of a type that we do not know", event("customer.created", { id: "cus_1" })],
    [
      "about a refund of a payment that is not ours",
      event("refund.created", { id: "re_1", payment_intent: null }),
    ],
  ])("takes an event %s, and saves nothing", async (_case, body) => {
    const { asked, send } = setup();

    expect(await send(...(await signed(body)))).toEqual(HEARD);
    expect(asked()).toEqual([]);
  });

  it("takes a larger body than the rest of the app, but not any", async () => {
    const { send } = setup();
    expect(await send(...(await signed(ofSize(200 * 1024))))).toEqual(HEARD);
    expect(await send(...(await signed(ofSize(256 * 1024))))).toEqual({ status: 413, body: "" });
  });

  it("fails when an event of ours looks different, so that somebody sees it", async () => {
    const { send } = setup();
    const events = captureEvents();

    const { status } = await send(
      ...(await signed(event("refund.created", { id: "marked-refund" }))),
    );

    expect(status).toBe(500);
    expect(events.last().error_name).toBe("UnreadableEvent");
    expect(events.text()).not.toContain("marked");
  });

  it("says yes only after it saved the event, so that Stripe sends it again", async () => {
    const stores = memoryShop();
    let isDown = true;

    const failing = Layer.effect(OrderStore)(
      Effect.map(OrderStore, (store) => ({
        ...store,
        startJobs: (jobs) =>
          isDown ? Effect.die(new Error("no database")) : store.startJobs(jobs),
      })),
    ).pipe(Layer.provideMerge(stores));

    const { ask, runJobs, savedStatus, stripe, tell } = setup({ stores: failing });
    const { id, payAt } = await ask();
    const session = stripe.pay(payAt);

    expect((await tell("checkout.session.completed", session, "one")).status).toBe(500);
    isDown = false;
    expect((await tell("checkout.session.completed", session, "one")).status).toBe(200);
    await runJobs();
    expect(await savedStatus(id)).toBe("paid");
  });

  it("leaves nothing of the event in a log or on a span", async () => {
    const events = captureEvents();
    const { spans, tracing } = recordSpans();
    const { ask, runJobs, stripe, tell } = setup({ tracing });
    const session = stripe.pay((await ask()).payAt);

    await tell("checkout.session.completed", session, "marked-event");
    await runJobs();
    expect(events.text()).toContain('"job_name":"sync_stripe"');
    expect(spans.map(({ name }) => name)).toContain("stripe.readSession");

    const seen = `${events.text()} ${inspect(
      spans.map(({ name, attributes, status, events: more }) => ({
        name,
        attributes,
        status,
        more,
      })),
      { depth: 20, maxStringLength: null, maxArrayLength: null },
    )}`;

    expect(
      [
        "marked-event",
        session.id,
        session.payment?.id ?? "",
        "ana@example.com",
        "whsec_",
        "rk_test",
      ].filter((text) => seen.includes(text)),
    ).toEqual([]);
  });
});

describe("an event during a deploy", () => {
  it.each<[string, ReadonlyArray<ReadyJob<Orders | OrderStore | Email | JobWake>>]>([
    ["does not know the job", []],
    ["has payments off", orderJobs],
  ])("waits for the new release when the old one %s", async (_case, known) => {
    const { ask, runJobs, savedStatus, stores, stripe, tell } = setup();
    const { id, payAt } = await ask();

    await tell("checkout.session.completed", stripe.pay(payAt));
    await Effect.runPromise(
      runDueJobs(known, BUDGET).pipe(
        Effect.provide(
          Layer.mergeAll(
            ordersWithoutPayments.pipe(Layer.provideMerge(stores)),
            noWake,
            emailLayer(null),
          ),
        ),
      ),
    );
    expect(await savedStatus(id)).toBe("open");
    vi.setSystemTime(NOW + 60 * SECOND);
    await runJobs();
    expect(await savedStatus(id)).toBe("paid");
  });
});

// The template has a guide for each host, and a project has one.
const ROOT = join(import.meta.dirname, "../../../..");
const GUIDES = globSync("{,*/}docs/deploy.md", { cwd: ROOT });

it.each(GUIDES)("is told in %s to send the events that the app reads, and no other", (path) => {
  const guide = readFileSync(join(ROOT, path), "utf8");
  const listed = guide.matchAll(/^ {3}- `((?:checkout|refund|charge)\.[a-z_.]+)`$/gmu);

  expect([...listed].map(([, name]) => name)).toEqual([...STRIPE_EVENTS.keys()]);
});
