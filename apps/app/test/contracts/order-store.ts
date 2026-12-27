import { Effect, type Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { NewJob } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { MAX_UNSETTLED, TURN_MS } from "../../src/server/business/orders/internal/kept.ts";
import { ORDER_MOVES, OrderStatus } from "../../src/server/business/orders/orders.ts";
import { OrderStore, type OrderStoreContract } from "../../src/server/business/orders/store.ts";
import { newPublicId, type PublicId } from "../../src/server/foundation/ids.ts";
import {
  HOUR,
  moveTo,
  newJob,
  newOrder,
  NOW,
  orderDatabaseContract,
  type RawOrders,
} from "./order-database.ts";
import { orderRulesContract } from "./order-rules.ts";
import { orderSeriesContract } from "./order-series.ts";

const openedAt = (at: number) => {
  const order = newOrder();

  return OrderStore.use((store) =>
    Effect.andThen(store.open(order, at), store.attach(order.id, `cs_${order.id}`)),
  );
};

// What the contract of the store does not show.
export interface OrderRows {
  // The names of the events of an order, oldest first.
  readonly events: (id: PublicId) => Promise<ReadonlyArray<string>>;
  readonly paymentId: (id: PublicId) => Promise<string | null>;
}

// `raw` is null for a store that is not a database.
export const orderStoreContract = (
  services: () => Layer.Layer<OrderStore | JobStore>,
  rows: OrderRows,
  raw: RawOrders | null,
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

  const inJobs = <A>(use: (store: JobStore["Service"]) => Effect.Effect<A>) =>
    Effect.runPromise(JobStore.use(use).pipe(Effect.provide(services())));

  // Which of these jobs were started.
  const started = (jobs: ReadonlyArray<NewJob>) =>
    Effect.runPromise(
      JobStore.use((store) =>
        Effect.filter(jobs, ({ id }) => Effect.map(store.find(id), Option.isSome)),
      ).pipe(Effect.provide(services())),
    );

  const found = async (id: PublicId) => Option.getOrThrow(await run((store) => store.find(id)));

  // An order in this status, reached with allowed moves.
  const inStatus = async (status: OrderStatus) => {
    const order = await opened();

    if (status !== "open") {
      await run((store) => store.move(order, moveTo(status), NOW));
    }

    return found(order.id);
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
      expect(await rows.events(order.id)).toEqual(["order.opened", "order.paid"]);
    });

    it("starts the job of the call that moved it, and never a second one", async () => {
      const order = await opened();
      const paid = moveTo("paid");
      const jobs = [newJob(), newJob(), newJob()];

      await Promise.all(
        jobs.map((job) => run((store) => store.move(order, { ...paid, job }, NOW))),
      );

      const [job, ...more] = await started(jobs);
      const after = await found(order.id);

      expect(more).toEqual([]);
      expect(after.jobId).toBe(job?.id);

      await run((store) => store.move(after, moveTo("refunded"), NOW));

      const refunded = await found(order.id);
      const late = newJob();

      await run((store) => store.move(refunded, { ...paid, job: late }, NOW));
      expect(await found(order.id)).toMatchObject({ status: "paid", jobId: job?.id });
      expect(await started([late])).toEqual([]);
    });

    it("puts the job on hold with the order, also while it runs, and lets it go on after", async () => {
      const order = await opened();
      const job = { ...newJob(), name: crypto.randomUUID() };

      const claimAt = async (now: number) =>
        Option.getOrNull(
          await inJobs((store) =>
            store.claim({
              names: [job.name],
              fitsMs: 60_000,
              maxRunning: 1_000,
              now,
              anyDueBefore: 0,
            }),
          ),
        );

      const moveNow = async (status: "paid" | "refunded" | "disputed", now: number) => {
        const move = { ...moveTo(status), job: null };

        await run((store) =>
          Effect.flatMap(store.find(order.id), (saved) =>
            store.move(Option.getOrThrow(saved), move, now),
          ),
        );
      };

      await run((store) => store.move(order, { ...moveTo("paid"), job }, NOW));

      const running = await claimAt(NOW);

      await moveNow("disputed", NOW + 1);
      // From one hold to another.
      await moveNow("refunded", NOW + 2);
      await inJobs((store) => store.record(running!, { to: "back", at: NOW + 3 }, NOW + 3));

      expect(running).toMatchObject({ id: job.id, tries: 1 });
      expect(await claimAt(NOW + 30 * HOUR)).toBeNull();

      await moveNow("paid", NOW + 30 * HOUR);

      const again = await claimAt(NOW + 30 * HOUR);

      expect(again).toMatchObject({ id: job.id, tries: 1, firstTriedAt: NOW + 30 * HOUR });
      await inJobs((store) => store.record(again!, { to: "done" }, NOW + 31 * HOUR));
      await moveNow("refunded", NOW + 32 * HOUR);
      await moveNow("paid", NOW + 33 * HOUR);
      expect(await claimAt(NOW + 34 * HOUR)).toBeNull();
    });

    it("is not paid without its job", async () => {
      const order = await opened();

      await expect(
        run((store) => store.move(order, { ...moveTo("paid"), job: null }, NOW)),
      ).rejects.toBeInstanceOf(Error);
      expect((await found(order.id)).status).toBe("open");
    });

    it.runIf(raw !== null)("stays open when its job cannot be saved", async () => {
      const order = await opened();
      const job = newJob([{ name: "make", timeoutMs: 0 }]);

      await expect(
        run((store) => store.move(order, { ...moveTo("paid"), job }, NOW)),
      ).rejects.toBeInstanceOf(Error);
      expect((await found(order.id)).status).toBe("open");
    });

    it("keeps the first payment and email when the order moves on", async () => {
      const order = await opened();
      const first = moveTo("paid");

      await run((store) => store.move(order, first, NOW));

      const paid = await found(order.id);

      await run((store) =>
        store.move(paid, { ...moveTo("refunded"), email: "bob@example.com" }, NOW),
      );
      expect(await found(order.id)).toMatchObject({ status: "refunded", email: "ana@example.com" });
      expect(await rows.paymentId(order.id)).toBe(first.paymentId);
    });

    it("gives one of five calls the turn to ask, and the next one five seconds later", async () => {
      const { id } = await opened();
      const ask = (now: number) => run((store) => store.takeTurn(id, now));
      const turns = await Promise.all(Array.from({ length: 5 }, () => ask(NOW)));

      expect(turns.filter(Boolean)).toHaveLength(1);
      expect([await ask(NOW + TURN_MS - 1), await ask(NOW + TURN_MS)]).toEqual([false, true]);
    });

    it("lets no older answer land after one that changed nothing, and writes no event for it", async () => {
      const paid = await inStatus("paid");

      expect(await run((store) => store.confirm(paid))).toBe(true);
      expect(await run((store) => store.confirm(paid))).toBe(false);
      expect(await run((store) => store.move(paid, moveTo("refunded"), NOW))).toBe(false);
      expect(await found(paid.id)).toEqual({ ...paid, version: paid.version + 1 });
      expect(await rows.events(paid.id)).toEqual(["order.opened", "order.paid"]);
    });

    it("refuses every move that is not on the list, and no other", async () => {
      const targets = OrderStatus.literals.filter((status) => status !== "open");

      const pairs = OrderStatus.literals.flatMap((from) =>
        targets.flatMap((to) => (from === to ? [] : [{ from, to }])),
      );

      const allowed = await Promise.all(
        pairs.map(async ({ from, to }) => {
          const order = await inStatus(from);

          return run((store) => store.move(order, moveTo(to), NOW)).then(
            () => `${from} ${to}`,
            () => null,
          );
        }),
      );

      expect(allowed.filter((pair) => pair !== null)).toEqual(
        pairs.flatMap(({ from, to }) => (ORDER_MOVES[from].includes(to) ? [`${from} ${to}`] : [])),
      );
    });

    it("never gives one session or one payment to two orders", async () => {
      const [one, two] = [await opened(), await opened()];
      const other = newOrder();
      const paid = moveTo("paid");

      await run((store) => store.open(other, NOW));
      await expect(
        run((store) => store.attach(other.id, one.checkoutSessionId ?? "")),
      ).rejects.toBeInstanceOf(Error);

      await run((store) => store.move(one, paid, NOW));
      await expect(run((store) => store.move(two, paid, NOW))).rejects.toBeInstanceOf(Error);
      expect((await found(two.id)).status).toBe("open");
    });

    it("notes a second payment once, also when five calls find it, and never the first one", async () => {
      const order = await opened();
      const paid = moveTo("paid");

      await run((store) => store.move(order, paid, NOW));

      const note = (paymentId: string) =>
        run((store) => store.noteSecondPayment(order.id, paymentId));

      const noted = await Promise.all(Array.from({ length: 5 }, () => note("pi_second")));

      expect(noted.filter(Boolean)).toHaveLength(1);
      expect(await note(paid.paymentId ?? "")).toBe(false);
      expect(await rows.events(order.id)).toEqual([
        "order.opened",
        "order.paid",
        "order.second_payment",
      ]);
    });

    // Some two hundred calls, which take seconds on a busy machine.
    it(
      "gives the open orders that wait longest, and others the next time",
      { timeout: 30_000 },
      async () => {
        // Before the orders of every other test here.
        const longAgo = Date.UTC(2020, 0, 1);

        // Each older than the next, so that the age alone would give the same ones again. One at a time,
        // because a local database drops some of many calls at once on a busy machine.
        const old = await Effect.runPromise(
          Effect.forEach(
            Array.from({ length: MAX_UNSETTLED + 1 }, (_value, index) => longAgo - index),
            openedAt,
            { concurrency: 1 },
          ).pipe(Effect.provide(services())),
        );

        const noPlace = newOrder();

        await run((store) => store.open(noPlace, longAgo));
        await Effect.runPromise(Effect.provide(openedAt(longAgo + HOUR), services()));

        const take = (now: number) => run((store) => store.takeUnsettled(longAgo + 1, now));
        const first = await take(NOW);
        const second = await take(NOW + 1);

        expect([first.length, second.length]).toEqual([MAX_UNSETTLED, MAX_UNSETTLED]);
        // A test that broke may have left an older one of its own.
        expect(new Set(old).isSubsetOf(new Set([...first, ...second]))).toBe(true);
      },
    );

    it("adds a mail only for an address that a paid order holds, and once for each cause", async () => {
      const order = await opened();
      const address = `Ana-${order.id}@b.example`;
      const paid = { ...moveTo("paid"), email: address };
      const [early, sent, again, other, late] = Array.from({ length: 5 }, () => newJob());
      const mail = (to: string, job = early!) => run((store) => store.startMail(to, job));

      await mail(address);
      await run((store) => store.move(order, paid, NOW));
      await mail(address, sent);
      await mail(address, { ...again!, cause: sent!.cause });
      await mail(address.toLowerCase(), other);

      const saved = await found(order.id);

      await run((store) => store.move(saved, moveTo("refunded"), NOW));
      await mail(address, late);
      expect(await started([early!, sent!, again!, other!, late!])).toEqual([sent]);
    });

    it("removes only the old orders that never got a place to pay", async () => {
      const longAgo = Date.now() - 30 * HOUR;
      const [old, young, sold] = [newOrder(), newOrder(), newOrder()];

      await run((store) => store.open(old, longAgo));
      await run((store) => store.open(young, longAgo + 6 * HOUR));
      await run((store) => store.open(sold, longAgo));
      await run((store) => store.attach(sold.id, `cs_${sold.id}`));
      await run((store) => store.purge(longAgo + HOUR));

      const left = await Promise.all(
        [old, young, sold].map(({ id }) => run((store) => store.find(id))),
      );

      expect(left.map(Option.isSome)).toEqual([false, true, true]);
    });

    orderSeriesContract(run, started);

    orderRulesContract(
      services,
      raw === null ? null : (id) => raw.setAsOwner(id, { email: null, input: "{}" }),
    );

    if (raw !== null) {
      orderDatabaseContract(raw, { run, inStatus, found });
    }
  });
};
