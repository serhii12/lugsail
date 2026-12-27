import { Option, Schema } from "effect";

import { readProblem } from "../../src/client/problem.ts";
import { openShop, type ShopParts } from "./shop.ts";

export const askIn = async (response: Response) => {
  const problem = readProblem(await response.json());

  if (problem === null || !("payment" in problem)) {
    throw new Error("The answer does not say where to pay");
  }

  return problem.payment;
};

const decodeStatus = Schema.decodeUnknownSync(Schema.Struct({ status: Schema.String }));

// The shop, with the steps of a buyer.
export const openPurchases = (parts: ShopParts) => {
  const shop = openShop(parts);

  const ask = async (key?: string) => askIn(await shop.buy(key));

  const statusOf = async (id: string) =>
    decodeStatus(await (await shop.readOrder(id)).json()).status;

  // As it is saved. The page would ask Stripe itself.
  const savedStatus = async (id: string) => Option.getOrThrow(await shop.find(id)).status;

  const askFor = async (thing: "results" | "posters") =>
    askIn(await shop.buy(undefined, thing === "posters" ? {} : undefined, { thing }));

  const bought = async () => {
    const { id, payAt } = await ask();
    const session = shop.stripe.pay(payAt);

    await shop.sync(session.id);

    return { id, session };
  };

  return { ...shop, ask, askIn, askFor, bought, savedStatus, statusOf };
};
