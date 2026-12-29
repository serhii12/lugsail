import { Effect, Layer } from "effect";
import { expect, it } from "vite-plus/test";

import { operate } from "../../hosting/operator.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import type { JobStore } from "../../src/server/business/jobs/store.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import type { openPurchases } from "../support/purchases.ts";
import { newOrder } from "./order-database.ts";

type Purchases = ReturnType<typeof openPurchases>;

interface Watched extends Pick<
  Purchases,
  "ask" | "bought" | "eventsOf" | "find" | "mailsFor" | "savedStatus" | "stripe" | "sync" | "tell"
> {
  readonly runAt: (minutes: ReadonlyArray<number>) => Promise<ReadonlyArray<void>>;
  readonly asked: () => ReadonlyArray<number>;
  readonly forget: () => void;
  // Runs once, after Stripe gave its next list of disputes and before the app has it.
  readonly beforeNextAnswer: (run: () => Promise<void>) => void;
}

const FOUR_DAYS = 4 * 24 * 60;

export const orderSyncContract = (
  open: () => Watched,
  stores: () => Layer.Layer<OrderStore | JobStore>,
) => {
  const command = async (id: string, answer = "yes") => {
    const lines = [id, answer];
    const questions: string[] = [];

    const ended = await operate(
      {
        args: ["sync-order"],
        ask: async (question) => {
          questions.push(question);

          return lines.shift();
        },
      },
      {
        ok: true,
        run: (program) =>
          Effect.runPromise(Effect.provide(program, Layer.merge(stores(), memorySessionStore()))),
      },
    );

    return { ...ended, shown: [...questions, ended.stdout, ended.stderr].join("\n") };
  };

  it("brings a dispute in line that was won after the repair stopped looking", async () => {
    const shop = open();
    const { id, session } = await shop.bought();
    const dispute = shop.stripe.dispute(session, "needs_response");

    await shop.sync(session.id);
    expect(await shop.savedStatus(id)).toBe("disputed");
    dispute.status = "won";
    await shop.runAt([FOUR_DAYS]);
    expect(await shop.savedStatus(id)).toBe("disputed");

    const before = await shop.find(id);

    shop.forget();
    expect(await command(id)).toMatchObject({
      exitCode: 0,
      stdout: `{"ref":"${id.slice(0, 8)}","was":"disputed"}\n`,
    });
    expect(shop.asked()[1]).toBe(0);
    expect(await shop.find(id)).toEqual(before);

    await shop.runAt([FOUR_DAYS + 1]);
    expect(await shop.savedStatus(id)).toBe("paid");
  });

  it("makes what was paid for once, however often the command runs", async () => {
    const shop = open();
    const { id, payAt } = await shop.ask();

    shop.stripe.pay(payAt);

    const first = await Promise.all(Array.from({ length: 5 }, () => command(id)));

    expect(first.map(({ exitCode }) => exitCode).toSorted((a, b) => a - b)).toEqual([
      0, 1, 1, 1, 1,
    ]);
    expect(await command(id)).toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining("still waits or runs"),
    });
    await shop.runAt([1, 2]);
    expect([await shop.savedStatus(id), shop.asked()[0], shop.mailsFor(id)]).toEqual([
      "paid",
      1,
      1,
    ]);

    expect(await command(id)).toMatchObject({ exitCode: 0 });
    await shop.runAt([3, 4]);
    expect([shop.asked()[0], shop.mailsFor(id)]).toEqual([2, 1]);
    expect(await shop.eventsOf(id)).toEqual(["order.opened", "order.paid"]);
  });

  it("ends in one right state next to the webhook of the same payment", async () => {
    const shop = open();
    const { id, payAt } = await shop.ask();
    const session = shop.stripe.pay(payAt);

    await Promise.all([command(id), shop.tell("checkout.session.completed", session)]);
    await Promise.all([shop.runAt([1]), shop.sync(session.id)]);
    await shop.runAt([2]);

    expect([await shop.savedStatus(id), shop.mailsFor(id)]).toEqual(["paid", 1]);
    expect(await shop.eventsOf(id)).toEqual(["order.opened", "order.paid"]);
  });

  it("does not save its older answer over the one of a webhook", async () => {
    const shop = open();
    const { id, session } = await shop.bought();

    await command(id);
    shop.beforeNextAnswer(async () => {
      shop.stripe.dispute(session, "needs_response");
      await shop.sync(session.id);
    });
    await shop.runAt([1]);

    expect(await shop.savedStatus(id)).toBe("disputed");
    expect(await shop.eventsOf(id)).toEqual(["order.opened", "order.paid", "order.disputed"]);
  });

  it("adds nothing without a Checkout session, an order or a yes", async () => {
    const shop = open();
    const order = newOrder();
    const { id } = await shop.ask();

    await Effect.runPromise(
      Effect.provide(
        OrderStore.use((store) => store.open(order, Date.now())),
        stores(),
      ),
    );
    shop.forget();

    const ends = [
      await command(order.id),
      await command(newPublicId()),
      await command(id.slice(0, 8)),
      await command(id, "no"),
    ];

    expect(ends.map(({ exitCode, stdout }) => [exitCode, stdout])).toEqual(ends.map(() => [1, ""]));
    expect(ends.map(({ stderr }) => stderr)).toEqual([
      expect.stringContaining("no Checkout session"),
      expect.stringContaining("No order has this ID"),
      expect.stringContaining("No order has this ID"),
      "Nothing changed.\n",
    ]);
    await shop.runAt([1]);
    expect(shop.asked()).toEqual([0, 0]);
  });

  it("shows nothing private of the order", async () => {
    const shop = open();
    const { id, session } = await shop.bought();
    const { shown } = await command(id);

    expect(shown).toContain(`Order ${id.slice(0, 8)}. The app has it as paid.`);

    const secrets = [id, session.id, session.payment?.id ?? "none", session.email ?? "none"];

    expect(secrets.filter((secret) => shown.includes(secret))).toEqual([]);
  });
};
