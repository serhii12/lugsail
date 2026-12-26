import { Effect, Layer, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { readProblem } from "../../src/client/problem.ts";
import { createShell } from "../../src/server/app/shell.ts";
import {
  type Action,
  action,
  type Call,
  execute,
  implement,
  type SignIn,
} from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { type Price, Sold } from "../../src/server/business/payments/payments.ts";
import { publicCall, userCalled } from "../support/calls.ts";
import { memoryPayments } from "../support/payments.ts";
import { requestsTo } from "../support/requests.ts";
import { memoryServices, testApp } from "../support/server.ts";
import { buyResult, shopRoutes } from "../support/shop.ts";

const INPUT = { text: "hello" };

const setup = (passesBotCheck = true) => {
  const { dependencies, idp } = testApp();
  const payments = memoryPayments();
  const services = Layer.merge(memoryServices()(), payments.layer);

  const app = createShell(
    { ...dependencies, services: () => services, botCheck: () => Promise.resolve(passesBotCheck) },
    shopRoutes,
  );

  const { send } = requestsTo(app, idp);

  const buy = (
    json: Readonly<Record<string, string | number>> = INPUT,
    key: string = crypto.randomUUID(),
  ) =>
    send("/api/public/orders", {
      method: "POST",
      json,
      headers: { "idempotency-key": key, "x-pay-with": "checkout" },
    });

  return { ...payments, buy };
};

const suspectedCall = (by: SignIn): Call => ({
  ...publicCall(),
  caller: { door: "mcp", user: userCalled("ana", by), membership: null },
  idempotencyKey: crypto.randomUUID(),
  passesBotCheck: Effect.succeed(false),
});

describe("an action with a price", () => {
  it("answers 402 with the place to pay, and sells once it is paid", async () => {
    const { buy, orders, pay } = setup();
    const key = crypto.randomUUID();
    const unpaid = await buy(INPUT, key);
    const [order] = orders();

    expect(unpaid.status).toBe(402);
    // As the page reads it.
    expect(readProblem(await unpaid.json())).toMatchObject({
      code: "payment-required",
      payment: { pay: "checkout", id: order?.id, payAt: `https://pay.test/${order?.id}` },
    });
    expect(order).toMatchObject({ action: "buy_result", input: INPUT, requestKey: key });

    // The refusal freed the key, so the same call asks again.
    expect((await buy(INPUT, key)).status).toBe(402);

    pay(order!.id);

    const sold = await buy(INPUT, key);

    expect([sold.status, await sold.json()]).toEqual([201, { id: order?.id, receipt: null }]);
    expect(orders()).toHaveLength(1);
  });

  it("takes no price from the caller", async () => {
    const { buy, orders } = setup();

    expect((await buy({ ...INPUT, amount: 1 })).status).toBe(422);
    expect(orders()).toEqual([]);
  });

  it("saves no order for a caller that may be a bot, but asks no software with a token", async () => {
    const { buy, orders, layer } = setup(false);

    expect((await buy()).status).toBe(403);
    expect(orders()).toEqual([]);

    const codeOf = (by: SignIn) =>
      Effect.runPromise(
        Effect.flip(execute(buyResult, suspectedCall(by), INPUT)).pipe(
          Effect.map(({ code }) => code),
          Effect.provide(Layer.merge(memoryIdempotencyStore(), layer)),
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
