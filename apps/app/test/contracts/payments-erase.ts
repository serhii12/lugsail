import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { ownTimes } from "../support/own-time.ts";
import type { openPurchases } from "../support/purchases.ts";
import type { ShopParts } from "../support/shop.ts";

// What an owner runs when a buyer wants to be forgotten, in this order. docs/launch.md has the same.
export interface EraseCommands {
  readonly jobs: string;
  readonly orders: string;
}

type Run = (statement: string) => Promise<ReadonlyArray<object>>;

const TABLES = [
  "SELECT * FROM orders",
  "SELECT details FROM order_events",
  "SELECT * FROM jobs",
  "SELECT * FROM job_steps",
];

const dumpWith = async (run: Run) => JSON.stringify(await Promise.all(TABLES.map(run)));

// `run` has the rights of whoever owns the tables.
export const eraseContract = (
  open: (parts: Pick<ShopParts, "sendMail">) => ReturnType<typeof openPurchases>,
  run: Run,
  commands: EraseCommands,
) =>
  describe("a buyer who wants to be forgotten", () => {
    ownTimes();

    it("has the two commands in the guide", () => {
      const guide = readFileSync(
        join(import.meta.dirname, "../../../../docs/launch.md"),
        "utf8",
      ).replaceAll(String.raw`\"`, '"');

      expect(guide).toContain(`${commands.jobs};`);
      expect(guide).toContain(commands.orders);
    });

    it("is gone from every table after two commands, and nobody else is", async () => {
      const { ask, eventsOf, readOrder, readResult, runJobs, savedStatus, stripe, sync, tell } =
        open({
          sendMail: async () => Response.json({ name: "validation_error" }, { status: 422 }),
        });

      const mark = crypto.randomUUID();
      const [gone, stays] = [`Ana.${mark}@reader.example`, `not-ana.${mark}@reader.example`];

      const buy = async (email: string) => {
        const { id, payAt } = await ask();

        const session = stripe.pay(payAt, email);

        await sync(session.id);

        return { id, session };
      };

      const [{ id: erased, session }, { id: kept }] = [await buy(gone), await buy(stays)];

      // The mail is refused for good, so both jobs keep the address that they were for.
      await runJobs();

      expect(await dumpWith(run)).toContain(`"${gone}`);

      // The first one finds the orders by the address that the second takes out.
      await run(commands.jobs.replaceAll("<address>", gone));
      await run(commands.orders.replaceAll("<address>", gone));

      const after = await dumpWith(run);

      expect([after.includes(`"${gone}`), after.includes(`\\"${gone}`)]).toEqual([false, false]);
      expect(after).toContain(stays);

      const answers = await Promise.all([erased, kept].map((id) => readResult(id)));

      // It is still paid, but nobody can say for what.
      expect(answers.map(({ status }) => status)).toEqual([404, 200]);
      expect(await (await readOrder(erased)).json()).toMatchObject({ status: "paid" });

      // Stripe still has the address, and gives it with every answer.
      await tell("refund.created", stripe.refund(session, 1200));
      await runJobs();
      expect(await savedStatus(erased)).toBe("refunded");
      expect(await eventsOf(erased)).toEqual(["order.opened", "order.paid", "order.refunded"]);
      expect(await dumpWith(run)).not.toContain(gone);
    });
  });
