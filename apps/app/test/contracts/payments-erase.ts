import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { JobStore } from "../../src/server/business/jobs/store.ts";
import { OrderStore } from "../../src/server/business/orders/store.ts";
import { captureEvents } from "../support/logs.ts";
import { ownTimes } from "../support/own-time.ts";
import type { openPurchases } from "../support/purchases.ts";
import type { ShopParts } from "../support/shop.ts";

type Run = (statement: string) => Promise<ReadonlyArray<object>>;

const GUIDE = readFileSync(join(import.meta.dirname, "../../../../docs/launch.md"), "utf8");

// The four commands of the guide, as an owner copies them. An apostrophe is written twice.
const commandsFor = (inGuide: RegExp, address: string) => {
  const found = [...GUIDE.matchAll(inGuide)].map(([, command = ""]) =>
    command.replaceAll(String.raw`\"`, '"').replaceAll("<address>", address.replaceAll("'", "''")),
  );

  expect(found.map((command) => command.split(" ", 2).join(" "))).toEqual([
    "SELECT id,",
    "UPDATE orders",
    "UPDATE orders",
    "DELETE FROM",
  ]);

  const [look = "", ofPayer = "", ofAll = "", jobs = ""] = found;

  return { look, ofPayer, ofAll, jobs };
};

const TABLES = [
  "SELECT * FROM orders",
  "SELECT details FROM order_events",
  "SELECT * FROM jobs",
  "SELECT * FROM job_steps",
  "SELECT * FROM idempotency_keys",
];

const dumpWith = async (run: Run) => JSON.stringify(await Promise.all(TABLES.map(run)));

// The address as a whole, and not the longer one that ends with it.
const holds = (dump: string, address: string) =>
  dump.includes(`"${address}`) || dump.includes(String.raw`\"${address}`);

interface Tools {
  // Finds the commands for this database in the guide.
  readonly inGuide: RegExp;
  readonly stores: () => Layer.Layer<OrderStore | JobStore>;
  readonly open: (
    parts: Partial<Pick<ShopParts, "sendMail" | "stores">>,
  ) => ReturnType<typeof openPurchases>;
  // With the rights of whoever owns the tables.
  readonly run: Run;
}

// Mails are refused for good, so every job keeps the address that it was for.
const refusing = {
  sendMail: async () => Response.json({ name: "validation_error" }, { status: 422 }),
};

// One buyer paid with the address. Another one only typed it, and paid with an address of their own.
const openTwoBuyers = async ({ inGuide, open, run }: Tools) => {
  const shop = open(refusing);
  const { askIn, buy, runJobs, stripe, sync } = shop;
  const mark = crypto.randomUUID().slice(0, 8);
  const [gone, stays] = [`Ana.O'Neil-${mark}@b.example`, `not-${mark}@b.example`];

  const order = async (email: string, text: string, thing?: "posters") => {
    const { id, payAt } = await askIn(await buy(undefined, { text }, thing && { thing }));
    const session = stripe.pay(payAt, email);

    await sync(session.id);

    return { id, session };
  };

  const paid = await order(gone, "hello");
  const naming = await order(stays, gone);
  // The job of a poster takes nothing of what was typed, so it holds the address of its buyer only.
  const poster = await order(stays, gone, "posters");
  const other = await order(`x${gone}`, `x${gone}`);

  await runJobs();
  expect(await dumpWith(run)).toContain(gone);

  return {
    ...shop,
    gone,
    stays,
    paid,
    naming,
    poster,
    other,
    commands: commandsFor(inGuide, gone),
  };
};

export const eraseContract = (tools: Tools) =>
  describe("a buyer who wants to be forgotten", () => {
    const { open, run } = tools;

    ownTimes();

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("shows first which orders hold the address, and why", async () => {
      const { commands, naming, paid, poster } = await openTwoBuyers(tools);
      const before = await dumpWith(run);
      const listed = await run(commands.look);

      expect(listed).toHaveLength(3);
      expect(listed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: paid.id, why: "paid by this address" }),
          expect.objectContaining({ id: naming.id, why: "only names it" }),
          expect.objectContaining({ id: poster.id, why: "only names it" }),
        ]),
      );
      expect(await dumpWith(run)).toBe(before);
    });

    it("is gone from the orders that they paid, and the buyer who named them keeps theirs", async () => {
      const { commands, eventsOf, gone, naming, other, paid, readResult, runJobs, ...shop } =
        await openTwoBuyers(tools);

      const jobOfNaming = await shop.jobOf(naming.id);

      await run(commands.ofPayer);
      await run(commands.jobs);

      const answers = await Promise.all([paid, naming, other].map(({ id }) => readResult(id)));

      expect(answers.map(({ status }) => status)).toEqual([404, 200, 200]);
      expect(await shop.jobOf(naming.id)).toBe(jobOfNaming);
      expect(await run(`SELECT id FROM jobs WHERE cause = '${paid.id}'`)).toEqual([]);

      // Stripe still has the address, and gives it with every answer.
      await shop.tell("refund.created", shop.stripe.refund(paid.session, 1200));
      await runJobs();
      expect(await shop.savedStatus(paid.id)).toBe("refunded");
      expect(await eventsOf(paid.id)).toEqual(["order.opened", "order.paid", "order.refunded"]);

      const orders = JSON.stringify(await run("SELECT email FROM orders"));

      expect(holds(orders, gone)).toBe(false);
    });

    it("is gone from every table when the owner clears all orders that hold the address", async () => {
      const { commands, gone, naming, other, paid, readResult, stays } = await openTwoBuyers(tools);

      await run(commands.ofAll);
      await run(commands.jobs);

      const after = await dumpWith(run);

      const answers = await Promise.all([paid, naming, other].map(({ id }) => readResult(id)));

      expect(holds(after, gone)).toBe(false);
      expect(after).not.toContain(stays);
      expect(answers.map(({ status }) => status)).toEqual([404, 404, 200]);
    });

    it("stays gone when they ask for their links between the two commands", async () => {
      const { commands, gone, resendLinks, runJobs } = await openTwoBuyers(tools);

      await run(commands.ofAll);
      await resendLinks(gone);
      await run(commands.jobs);
      await resendLinks(gone);
      await runJobs();
      expect(holds(await dumpWith(run), gone)).toBe(false);
    });

    it("stays gone when the owner clears it while they ask for their links", async () => {
      let clear: (() => Promise<void>) | null = null;

      // After the addresses were read, and before a mail is added.
      const stores = Layer.effect(OrderStore)(
        Effect.map(OrderStore, (store) => ({
          ...store,
          savedAddresses: (address) =>
            Effect.tap(store.savedAddresses(address), () => Effect.promise(async () => clear?.())),
        })),
      ).pipe(Layer.provideMerge(tools.stores()));

      const { commands, gone, resendLinks, runJobs } = await openTwoBuyers({
        ...tools,
        open: (parts) => open({ ...parts, stores }),
      });

      clear = async () => {
        await run(commands.ofAll);
        await run(commands.jobs);
      };

      expect((await resendLinks(gone)).status).toBe(200);
      expect(holds(await dumpWith(run), gone)).toBe(false);
      await runJobs();
      expect(holds(await dumpWith(run), gone)).toBe(false);
    });

    it("was never saved when they asked for links and paid for nothing", async () => {
      const { resendLinks, runJobs } = open(refusing);
      const logs = captureEvents();
      const unknown = `nobody-${crypto.randomUUID()}@b.example`;
      const answer = await resendLinks(unknown);

      await runJobs();
      expect(answer.ok).toBe(true);
      expect(logs.text()).toContain("/api/public/orders/links");
      expect(logs.text()).not.toContain(unknown);
      expect(await dumpWith(run)).not.toContain(unknown);
    });
  });
