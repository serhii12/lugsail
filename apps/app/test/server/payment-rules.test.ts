import { describe, expect, it } from "vite-plus/test";

import { isUsed, priceProblems } from "../../scripts/price-rules.ts";

describe("payments", () => {
  const price = { amount: 1200 };
  const sells = [{ actions: [{ name: "buy_result", allowed: "anyone", price }] }];
  const sellsNothing = [{ actions: [{ name: "read_result", allowed: "anyone" }] }];

  it("are on when something has a price, and off when nothing has", () => {
    expect([priceProblems(sells, true), priceProblems(sellsNothing, false)]).toEqual([[], []]);
    expect(priceProblems(sells, false)).toEqual([
      "PAYMENTS in settings.ts is null, but these actions have a price: buy_result.",
    ]);
    expect(priceProblems(sellsNothing, true)).toEqual([
      "PAYMENTS in settings.ts is set, but no action has a price.",
    ]);
  });

  it("ask nothing of an app that sells nothing for what only a sale needs", () => {
    const names = ["resend_links", "order_links", "send_email"];

    expect(names.map((name) => isUsed(name, false))).toEqual([false, false, true]);
    expect(names.map((name) => isUsed(name, true))).toEqual([true, true, true]);
  });
});
