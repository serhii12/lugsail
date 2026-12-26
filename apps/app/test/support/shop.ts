// A small product that exists only in tests: a result with a price, for a buyer with no account.
import { Schema } from "effect";
import { Hono } from "hono";

import { publicArea } from "../../src/server/app/areas.ts";
import { serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { Sold } from "../../src/server/business/payments/payments.ts";

const actions = {
  buyResult: action({
    name: "buy_result",
    does: "Buy the full result.",
    allowed: "anyone",
    once: true,
    costs: true,
    price: { amount: 1200, currency: "usd", title: "Full result", page: (id) => `/r?id=${id}` },
    input: Schema.Struct({ text: Schema.String.check(Schema.isMaxLength(20)) }),
    output: Sold,
    refuses: [],
  }),
};

export const { buyResult } = implement(actions, {});

export const shopRoutes = new Hono<AppEnv>().route(
  "/public",
  publicArea().post("/orders", serveJson(buyResult, { respond: (c, sold) => c.json(sold, 201) })),
);
