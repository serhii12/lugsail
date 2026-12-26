import { Effect, type Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  type Move,
  type NewOrder,
  ORDER_MOVES,
  OrderStatus,
  OrderStore,
  type OrderStoreContract,
  TURN_MS,
} from "../../src/server/business/orders/orders.ts";
import { newPublicId, type PublicId } from "../../src/server/foundation/ids.ts";

const NOW = Date.UTC(2026, 11, 26);

const newOrder = (): NewOrder => ({
  id: newPublicId(),
  requestKey: crypto.randomUUID(),
  action: "buy_result",
  input: '{"text":"hello"}',
  title: "Full result",
  page: "/r?id=1",
  amount: 1200,
  currency: "usd",
});

const isPaying = (status: OrderStatus): boolean => status !== "open" && status !== "expired";

const moveTo = (status: Move["status"]): Move => ({
  status,
  paymentId: status === "expired" ? null : `pi_${crypto.randomUUID()}`,
  email: status === "expired" ? null : "ana@example.com",
});

// What only the database itself can show.
export interface OrderRows {
  // Writes these columns of one order, with the rights of the app and past every rule of the store.
  readonly set: (id: PublicId, columns: Readonly<Record<string, string | number>>) => Promise<void>;
  // The names of the events of an order, oldest first.
  readonly events: (id: PublicId) => Promise<ReadonlyArray<string>>;
}

export const orderStoreContract = (
  services: () => Layer.Layer<OrderStore>,
  rows: OrderRows | null,
) => {
  const run = <A, E>(use: (store: OrderStoreContract) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.provide(OrderStore.use(use), services()));

  const opened = async () => {
    const order = newOrder();
    const session = `cs_${crypto.randomUUID()}`;

    await run((store) => store.open(order, NOW));

    await run((store) => store.attach(order.id, session));

    return Option.getOrThrow(await run((store) => store.findBySession(session)));
  };

  const found = async (id: PublicId) => Option.getOrThrow(await run((store) => store.find(id)));

  const set: OrderRows["set"] = async (id, columns) => rows?.set(id, columns);

  // An order in this status, reached with allowed moves.
  const inStatus = async (status: OrderStatus) => {
    const order = await opened();

    if (status !== "open") {
      await run((store) => store.move(order, moveTo(status), NOW));
    }

    return order.id;
  };

  describe("the orders", () => {
    it("keeps one order for each key, for the same action and input only", async () => {
      const order = newOrder();
      const again = () => run((store) => store.open({ ...order, id: newPublicId() }, NOW));
      const ids = await Promise.all(Array.from({ length: 5 }, async () => (await again()).id));

      expect(new Set(ids).size).toBe(1);

      const refusals = [{ input: '{"text":"bye"}' }, { action: "buy_poster" }].map((other) =>
        run((store) => Effect.flip(store.open({ ...order, ...other }, NOW))),
      );

      expect((await Promise.all(refusals)).map(({ code }) => code)).toEqual([
        "idempotency-key-reused",
        "idempotency-key-reused",
      ]);
    });

    it("keeps the first of two Checkout sessions, and names it to both", async () => {
      const order = newOrder();

      await run((store) => store.open(order, NOW));

      const [one, two] = await Promise.all(
        ["cs_one", "cs_two"].map((name) =>
          run((store) => store.attach(order.id, `${name}_${order.id}`)),
        ),
      );

      expect(one).toMatch(/^cs_/u);
      expect(two).toBe(one);
      expect((await found(order.id)).checkoutSessionId).toBe(one);
    });

    it("moves only from the version that was read, and writes one event for each move", async () => {
      const order = await opened();
      const paid = moveTo("paid");
      const move = () => run((store) => store.move(order, paid, NOW));
      const moved = await Promise.all([move(), move(), move()]);

      expect(moved.filter(Boolean)).toHaveLength(1);
      expect(await found(order.id)).toMatchObject({ status: "paid", email: "ana@example.com" });

      // Stripe was asked before the order was paid, and answers late.
      expect(await run((store) => store.move(order, moveTo("expired"), NOW))).toBe(false);
      expect(await found(order.id)).toMatchObject({ status: "paid", version: order.version + 1 });
      expect((await rows?.events(order.id)) ?? ["order.opened", "order.paid"]).toEqual([
        "order.opened",
        "order.paid",
      ]);
    });

    it("keeps the first payment and email when the order moves on", async () => {
      const order = await opened();

      await run((store) => store.move(order, moveTo("paid"), NOW));

      const paid = await found(order.id);

      await run((store) =>
        store.move(paid, { ...moveTo("refunded"), email: "bob@example.com" }, NOW),
      );
      expect(await found(order.id)).toMatchObject({ status: "refunded", email: "ana@example.com" });
    });

    it("gives one of five calls the turn to ask, and the next one five seconds later", async () => {
      const { id } = await opened();
      const ask = (now: number) => run((store) => store.takeTurn(id, now));
      const turns = await Promise.all(Array.from({ length: 5 }, () => ask(NOW)));

      expect(turns.filter(Boolean)).toHaveLength(1);
      expect([await ask(NOW + TURN_MS - 1), await ask(NOW + TURN_MS)]).toEqual([false, true]);
    });

    describe.runIf(rows !== null)("which the database guards", () => {
      it("against every move that is not on the list, and no other", async () => {
        const pairs = OrderStatus.literals.flatMap((from) =>
          OrderStatus.literals.flatMap((to) => (from === to ? [] : [{ from, to }])),
        );

        const allowed = await Promise.all(
          pairs.map(async ({ from, to }) => {
            const id = await inStatus(from);

            // With a payment for the statuses that need one, so that only the move can be wrong.
            const payment =
              isPaying(to) && !isPaying(from) ? { payment_id: `pi_${id}`, paid_at: NOW } : {};

            return set(id, { status: to, ...payment }).then(
              () => `${from} ${to}`,
              () => null,
            );
          }),
        );

        expect(allowed.filter((pair) => pair !== null)).toEqual(
          pairs.flatMap(({ from, to }) =>
            ORDER_MOVES[from].includes(to) ? [`${from} ${to}`] : [],
          ),
        );
      });

      it.each<[string, OrderStatus, Readonly<Record<string, string | number>>]>([
        ["paid with no payment", "open", { status: "paid" }],
        ["a second session", "open", { checkout_session_id: "cs_other" }],
        ["a second payment", "paid", { payment_id: "pi_other" }],
        ["another amount", "open", { amount: 1 }],
        ["another input", "paid", { input: "{}" }],
      ])("against %s", async (_case, status, columns) => {
        const id = await inStatus(status);

        await expect(set(id, columns)).rejects.toBeInstanceOf(Error);
      });
    });
  });
};
