import { type Effect, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { NewJob } from "../../src/server/business/jobs/jobs.ts";
import type { OrderStatus } from "../../src/server/business/orders/orders.ts";
import type {
  Move,
  NewOrder,
  OrderStoreContract,
  SavedOrder,
} from "../../src/server/business/orders/store.ts";
import { newPublicId, type PublicId } from "../../src/server/foundation/ids.ts";

export const NOW = Date.UTC(2026, 11, 26);
export const HOUR = 60 * 60_000;

export const newOrder = (): NewOrder => ({
  id: newPublicId(),
  requestKey: crypto.randomUUID(),
  action: "buy_result",
  input: '{"text":"hello"}',
  title: "Ticket",
  page: "/r?id=1",
  backTo: "/",
  amount: 1200,
  currency: "usd",
  makes: "{}",
});

export const newJob = (steps: NewJob["steps"] = [{ name: "make", timeoutMs: 1_000 }]): NewJob => ({
  id: newPublicId(),
  name: "make_result",
  cause: crypto.randomUUID(),
  input: "{}",
  steps,
  now: NOW,
});

export const moveTo = (status: Move["status"]): Move => ({
  status,
  paymentId: status === "expired" ? null : `pi_${crypto.randomUUID()}`,
  email: status === "expired" ? null : "ana@example.com",
  job: status === "paid" ? newJob() : null,
});

type Columns = Readonly<Record<string, string | number | null>>;

// With the rights of the app, and past every rule of the store.
export interface RawOrders {
  readonly set: (id: PublicId, columns: Columns) => Promise<void>;
  readonly remove: (id: PublicId) => Promise<void>;
  // With the rights of whoever owns the tables.
  readonly setAsOwner: (id: PublicId, columns: Columns) => Promise<void>;
}

interface Tools {
  readonly run: <A, E>(use: (store: OrderStoreContract) => Effect.Effect<A, E>) => Promise<A>;
  readonly inStatus: (status: OrderStatus) => Promise<SavedOrder>;
  readonly found: (id: PublicId) => Promise<SavedOrder>;
}

// What the database itself refuses, past the store.
export const orderDatabaseContract = (raw: RawOrders, { run, inStatus, found }: Tools) =>
  describe("which the database guards", () => {
    it.each<[string, OrderStatus, Columns]>([
      ["a closed order that opens again", "expired", { status: "open", version: 9 }],
      ["paid with no payment", "open", { status: "paid", version: 9 }],
      ["a move that keeps the version", "open", { status: "expired" }],
      ["a version that goes down", "paid", { version: 1 }],
      ["a version below one", "open", { version: 0 }],
      ["a second session", "open", { checkout_session_id: "cs_other" }],
      ["a second payment", "paid", { payment_id: "pi_other" }],
      ["another amount", "open", { amount: 1 }],
      ["another input", "paid", { input: '{"text":"bye"}' }],
      ["another job to start", "open", { makes: '{"name":"other"}' }],
      ["a second job", "paid", { job_id: "other" }],
      ["another way back", "open", { back_to: "/other" }],
    ])("against %s", async (_case, status, columns) => {
      const { id } = await inStatus(status);

      await expect(raw.set(id, columns)).rejects.toBeInstanceOf(Error);
    });

    it("but lets the owner erase what a buyer typed, and Stripe does not bring it back", async () => {
      const paid = await inStatus("paid");

      await raw.setAsOwner(paid.id, { email: null, input: "{}" });

      const erased = { ...paid, email: null, input: "{}" };

      expect(await found(paid.id)).toEqual(erased);
      await run((store) => store.move(erased, moveTo("refunded"), NOW));
      expect(await found(paid.id)).toMatchObject({ status: "refunded", email: null });
    });

    it.each<[string, Columns]>([
      ["another input", { input: '{"text":"bye"}' }],
      ["the input but not the address", { input: "{}" }],
      ["an amount beside it", { input: "{}", email: null, amount: 1 }],
      ["an action beside it", { input: "{}", email: null, action: "buy_poster" }],
      ["a title beside it", { input: "{}", email: null, title: "Other" }],
    ])("also against the owner who changes %s", async (_case, columns) => {
      const { id } = await inStatus("paid");

      await expect(raw.setAsOwner(id, columns)).rejects.toBeInstanceOf(Error);
    });

    it("against an address for an order that was erased, also before it was paid", async () => {
      const open = await inStatus("open");

      await raw.setAsOwner(open.id, { email: null, input: "{}" });
      await expect(raw.set(open.id, { email: "ana@example.com" })).rejects.toBeInstanceOf(Error);
      await run((store) => store.move(open, moveTo("paid"), NOW));
      expect(await found(open.id)).toMatchObject({ status: "paid", email: null });
    });

    it("against a new order that looks erased", async () => {
      await expect(
        run((store) => store.open({ ...newOrder(), input: "{}" }, NOW)),
      ).rejects.toBeInstanceOf(Error);
    });

    it("against the removal of an order, but for an old one with no place to pay", async () => {
      const [young, old, sold] = [newOrder(), newOrder(), newOrder()];
      const longAgo = Date.now() - 25 * HOUR;

      await run((store) => store.open(young, Date.now() - 23 * HOUR));
      await run((store) => store.open(old, longAgo));
      await run((store) => store.open(sold, longAgo));
      await run((store) => store.attach(sold.id, `cs_${sold.id}`));

      await expect(raw.remove(young.id)).rejects.toThrow(/./u);
      await expect(raw.remove(sold.id)).rejects.toThrow(/./u);
      await raw.remove(old.id);
      expect(await run((store) => store.find(old.id))).toEqual(Option.none());
    });
  });
