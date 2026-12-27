import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { OrderStore } from "../../src/server/business/orders/orders.ts";
import { memoryShop } from "../support/memory-shop.ts";
import { openPurchases } from "../support/purchases.ts";
import type { Fetcher } from "../support/shop.ts";

const setup = (between?: (fetcher: Fetcher) => Fetcher) =>
  openPurchases({
    stores: memoryShop(),
    keys: memoryIdempotencyStore(),
    ...(between !== undefined && { between }),
  });

const BROKE = "Something broke on our side";

describe("a page for something that is not paid", () => {
  it.each([
    ["en-GB,en;q=0.9", "This is not paid yet.", "Pay now"],
    ["de", "Das ist noch nicht bezahlt.", "Jetzt bezahlen"],
    ["es-MX,es;q=0.8", "Esto todavía no está pagado.", "Pagar ahora"],
    ["fr", "Ce n’est pas encore payé.", "Procéder au paiement"],
    ["ja", "まだ支払いが完了していません。", "今すぐ支払う"],
    ["pt-BR", "This is not paid yet.", "Pay now"],
  ])("says so to a reader of %s, with the way to pay", async (language, text, pay) => {
    const { ask, openPage } = setup();
    const { id, payAt } = await ask();
    const response = await openPage(id, language);
    const html = await response.text();

    expect(response.status).toBe(409);
    expect(html).toContain(`>${text}</h1>`);
    expect(html).toMatch(new RegExp(`<a href="${payAt}"[^>]*>${pay}</a>`, "u"));
    expect(html).not.toContain(BROKE);
  });

  it("offers no way to pay when the order has none any more", async () => {
    const { ask, bought, openPage, stripe, sync } = setup();
    const expired = await ask();
    const refunded = await bought();

    stripe.expire(expired.payAt);
    stripe.refund(refunded.session, 1200);
    await sync(refunded.session.id);

    const pages = await Promise.all([expired, refunded].map(({ id }) => openPage(id, "en")));
    const texts = await Promise.all(pages.map((page) => page.text()));

    expect(pages.map(({ status }) => status)).toEqual([409, 409]);
    expect(texts.map((html) => html.includes("not paid yet"))).toEqual([true, true]);
    expect(texts.join("")).not.toContain("Pay now");
  });

  it("says that it is not paid also when Stripe does not answer", async () => {
    let isDown = false;

    const { ask, openPage } = setup((fetcher) => (url, init) => {
      if (isDown) {
        return Promise.reject(new Error("no route"));
      }

      return fetcher(url, init);
    });

    const { id } = await ask();

    isDown = true;

    const html = await (await openPage(id, "en")).text();

    expect(html).toContain("not paid yet");
    expect(html).not.toContain("Pay now");
  });

  it("shows what was paid for", async () => {
    const { bought, openPage } = setup();
    const { id } = await bought();

    expect((await openPage(id, "en")).status).toBe(200);
  });

  it("never tells the API where to pay for an order that it only names", async () => {
    const { ask, readResult } = setup();
    const { id } = await ask();

    expect(await (await readResult(id)).text()).not.toContain("stripe");
  });
});

it("keeps the general text for a page that broke", async () => {
  const failing = Layer.effect(OrderStore)(
    Effect.map(OrderStore, (store) => ({
      ...store,
      find: () => Effect.die(new Error("no database")),
    })),
  ).pipe(Layer.provideMerge(memoryShop()));

  const { openPage } = openPurchases({ stores: failing, keys: memoryIdempotencyStore() });
  const response = await openPage("x".repeat(43), "en");

  expect(response.status).toBe(500);
  expect(await response.text()).toContain(BROKE);
});
