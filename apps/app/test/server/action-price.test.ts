import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { readProblem } from "../../src/client/problem.ts";
import type { PaymentProblem } from "../../src/server/app/problem.ts";
import { type Action, action, implement } from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { type Price, Sold } from "../../src/server/business/payments/payments.ts";
import { jsonOf } from "../support/http.ts";
import { memoryShop } from "../support/memory-shop.ts";
import { askIn } from "../support/purchases.ts";
import { codeOf } from "../support/requests.ts";
import { buyResult } from "../support/shop-products.ts";
import { openShop } from "../support/shop.ts";

const setup = (passesBotCheck = true) =>
  openShop({
    stores: memoryShop(),
    keys: memoryIdempotencyStore(),
    botCheck: () => Promise.resolve(passesBotCheck),
  });

describe("an action with a price", () => {
  it("answers 402 with the place to pay, and sells once it is paid", async () => {
    const { buy, stripe } = setup();
    const key = crypto.randomUUID();
    const unpaid = await buy(key);

    const payment = await askIn(unpaid);
    const [session] = stripe.sessions.values();

    expect(unpaid.status).toBe(402);
    expect(payment).toEqual({
      pay: "checkout",
      id: session?.client_reference_id,
      payAt: expect.stringContaining(`/${session?.id}`),
    });

    // The refusal freed the key, so the same call asks again.
    expect((await buy(key)).status).toBe(402);

    stripe.pay(payment.payAt);

    const sold = await buy(key);

    expect([sold.status, await sold.json()]).toEqual([201, { id: payment.id, receipt: null }]);
    expect(stripe.sessions.size).toBe(1);
  });

  it("takes no price from the caller", async () => {
    const { buy, stripe } = setup();

    expect((await buy(crypto.randomUUID(), { text: "hello", amount: 1 })).status).toBe(422);
    expect(stripe.sessions.size).toBe(0);
  });

  it("opens no order for a caller that may be a bot, but asks no software with a token", async () => {
    const { buy, signedIn, stripe } = setup(false);

    const answerTo = async (headers: Readonly<Record<string, string>>) => {
      const response = await buy(undefined, undefined, { headers });

      return [response.status, await codeOf(response)];
    };

    const refused = [403, "bot-check-failed"];

    expect(await answerTo({})).toEqual(refused);
    // A bad token is no reason for a 401 where nobody has to sign in.
    expect(await answerTo({ authorization: "Bearer bad" })).toEqual(refused);
    expect(await answerTo(await signedIn("ana", "session"))).toEqual(refused);
    expect(stripe.sessions.size).toBe(0);
    expect(await answerTo(await signedIn("ana", "token"))).toEqual([402, "payment-required"]);
  });

  it("says where to pay in the 402 only, and the page believes no other answer", async () => {
    const { buy } = setup();
    const unpaid = await jsonOf<PaymentProblem>(await buy());
    const invalid = await (await buy(undefined, { text: "hello", amount: 1 })).json();

    expect(invalid).not.toHaveProperty("payment");
    expect(readProblem({ ...unpaid })).toHaveProperty("payment", unpaid.payment);
    expect(readProblem({ ...unpaid, status: 500, code: "internal" })).not.toHaveProperty("payment");
  });
});

const PRICE = buyResult.action.price;

const { costs: _costs, ...FREE } = {
  does: "Buy it.",
  allowed: "anyone",
  once: true,
  costs: true,
  price: PRICE,
  input: buyResult.action.input,
  output: Sold,
  refuses: [],
} as const;

const TWICE = {
  does: "Buy it.",
  allowed: "anyone",
  costs: true,
  price: PRICE,
  input: buyResult.action.input,
  output: Sold,
  refuses: [],
} as const;

const GOOD = { ...TWICE, once: true } as const;

const never = () => Effect.die("never runs");

let made = 0;

const start = (fields: Omit<Action, "name">) => () => {
  made += 1;

  return implement({ it: action<Action>({ ...fields, name: `buy_${made}_it` }) }, { it: never });
};

const priced = (changes: Partial<Price>) => ({ ...GOOD, price: { ...PRICE, ...changes } });

describe("a price that stops the start-up", () => {
  it.each<[string, Omit<Action, "name">, string]>([
    ["for signed-in people", { ...GOOD, allowed: "signed-in" }, 'needs allowed: "anyone"'],
    ["on an action that may run twice", TWICE, "needs once: true"],
    ["on an action that says it is free", FREE, "costs: true"],
    ["on an action that a person must confirm", { ...GOOD, confirm: true }, "cannot have confirm"],
    ["with an answer of its own", { ...GOOD, output: Schema.Null }, "needs output: Sold"],
    ["with a refusal of its own", { ...GOOD, refuses: ["sold-out"] }, "refuses: []"],
    ["of nothing", priced({ amount: 0 }), "price.amount"],
    ["of half a cent", priced({ amount: 0.5 }), "price.amount"],
    ["above what a card takes", priced({ amount: 1_000_000_000 }), "price.amount"],
    ["for a thing with a blank name", priced({ title: " " }), "price.title"],
    ["in no currency", priced({ currency: "usx" }), "price.currency"],
    ["with the ID in the path", priced({ page: (id) => `/r/${id}` }), "price.page"],
    ["with a page on another site", priced({ page: (id) => `//a.test/?id=${id}` }), "price.page"],
    ["with a way back to another site", priced({ backTo: "//a.test/" }), "price.backTo"],
    ["with a run function", GOOD, "its run function never runs"],
  ])("%s", (_case, fields, message) => {
    expect(start(fields)).toThrow(message);
  });
});
