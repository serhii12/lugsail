import { afterEach, expect, it, vi } from "vite-plus/test";

import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { memoryOrderStore } from "../../src/server/business/orders/internal/stores/memory.ts";
import { askIn } from "../support/purchases.ts";
import { openShop } from "../support/shop.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("ends the connection when Stripe starts to answer and then stalls", async () => {
  const stalled = Promise.withResolvers<AbortSignal | null | undefined>();
  let isStalling = false;

  const { buy, stripe, sync } = openShop({
    orders: memoryOrderStore(),
    keys: memoryIdempotencyStore(),
    between: (fetcher) => async (url, init) => {
      if (!isStalling) {
        return fetcher(url, init);
      }

      stalled.resolve(init.signal);

      return new Response(new ReadableStream());
    },
  });

  const { id } = stripe.pay((await askIn(await buy())).payAt);

  isStalling = true;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });

  const synced = Promise.allSettled([sync(id)]);
  const signal = await stalled.promise;

  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(await synced).toMatchObject([
    { status: "rejected", reason: { name: "StripeUnreachable" } },
  ]);
  expect(signal?.aborted).toBe(true);
});
