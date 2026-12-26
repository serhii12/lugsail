import { Effect, Layer, Option, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { readProblem } from "../../src/client/problem.ts";
import {
  type Action,
  action,
  type Call,
  execute,
  implement,
  type SignIn,
} from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { memoryOrderStore } from "../../src/server/business/orders/internal/stores/memory.ts";
import { type Price, Sold } from "../../src/server/business/payments/payments.ts";
import { publicCall, userCalled } from "../support/calls.ts";
import { buyResult, openShop } from "../support/shop.ts";

const setup = (passesBotCheck = true) =>
  openShop({
    orders: memoryOrderStore(),
    botCheck: () => Promise.resolve(passesBotCheck),
  });

const suspectedCall = (by: SignIn): Call => ({
  ...publicCall(),
  caller: { door: "mcp", user: userCalled("ana", by), membership: null },
  idempotencyKey: crypto.randomUUID(),
  passesBotCheck: Effect.succeed(false),
});

describe("an action with a price", () => {
  it("answers 402 with the place to pay, and sells once it is paid", async () => {
    const { buy, stripe } = setup();
    const key = crypto.randomUUID();
    const unpaid = await buy(key);

    // As the page reads it.
    const { code, payment } = Option.getOrThrow(
      Option.fromNullishOr(readProblem(await unpaid.json())),
    );

    const [session] = stripe.sessions.values();

    expect([unpaid.status, code]).toEqual([402, "payment-required"]);
    expect(payment).toEqual({
      pay: "checkout",
      id: session?.client_reference_id,
      payAt: expect.stringContaining(`/${session?.id}`),
    });

    // The refusal freed the key, so the same call asks again.
    expect((await buy(key)).status).toBe(402);

    stripe.pay(payment?.payAt ?? "");

    const sold = await buy(key);

    expect([sold.status, await sold.json()]).toEqual([201, { id: payment?.id, receipt: null }]);
    expect(stripe.sessions.size).toBe(1);
  });

  it("takes no price from the caller", async () => {
    const { buy, stripe } = setup();

    expect((await buy(crypto.randomUUID(), { text: "hello", amount: 1 })).status).toBe(422);
    expect(stripe.sessions.size).toBe(0);
  });

  it("opens no order for a caller that may be a bot, but asks no software with a token", async () => {
    const { buy, stripe, payments } = setup(false);

    expect((await buy()).status).toBe(403);
    expect(stripe.sessions.size).toBe(0);

    const codeOf = (by: SignIn) =>
      Effect.runPromise(
        Effect.flip(execute(buyResult, suspectedCall(by), { text: "hello" })).pipe(
          Effect.map(({ code }) => code),
          Effect.provide(Layer.merge(memoryIdempotencyStore(), payments)),
        ),
      );

    expect(await codeOf("token")).toBe("payment-required");
    expect(await codeOf("session")).toBe("bot-check-failed");
  });
});

const PRICE = buyResult.action.price;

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
    ["with an answer of its own", { ...GOOD, output: Schema.Null }, "needs output: Sold"],
    ["with a refusal of its own", { ...GOOD, refuses: ["sold-out"] }, "refuses: []"],
    ["of nothing", priced({ amount: 0 }), "price.amount"],
    ["of half a cent", priced({ amount: 0.5 }), "price.amount"],
    ["in no currency", priced({ currency: "usx" }), "price.currency"],
    ["with the ID in the path", priced({ page: (id) => `/r/${id}` }), "price.page"],
    ["with a page on another site", priced({ page: (id) => `//a.test/?id=${id}` }), "price.page"],
    ["with a run function", GOOD, "its run function never runs"],
  ])("%s", (_case, fields, message) => {
    expect(start(fields)).toThrow(message);
  });
});
