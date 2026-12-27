import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import type { openPurchases } from "../support/purchases.ts";

type Run = (statement: string) => Promise<ReadonlyArray<object>>;

const GUIDE = readFileSync(join(import.meta.dirname, "../../../../docs/operations.md"), "utf8");

interface Tools {
  // Finds the commands for this database in the guide.
  readonly inGuide: RegExp;
  readonly open: () => ReturnType<typeof openPurchases>;
  // With the rights of whoever owns the tables.
  readonly run: Run;
}

const fill = (statement: string, values: Readonly<Record<string, string>>): string =>
  statement
    .replaceAll(String.raw`\"`, '"')
    .replaceAll(/<([a-z-]+)>/gu, (_hole, name: string) => values[name] ?? `no ${name}`);

export const operationsContract = ({ inGuide, open, run }: Tools) =>
  describe("the commands of the operations guide", () => {
    const reads = [...GUIDE.matchAll(inGuide)]
      .flatMap(([, block = ""]) => block.split(/;\n/u))
      .filter(
        (statement) =>
          statement.startsWith("SELECT ") && !/set_config|terminate_backend/u.test(statement),
      );

    const readsOf = (start: string) => reads.filter((statement) => statement.startsWith(start));

    it("run on the newest schema", async () => {
      expect(reads.length).toBeGreaterThanOrEqual(10);

      await Promise.all(reads.map((statement) => run(fill(statement, {}))));
    });

    it("find an order, its events and its job, by the ID and by the address", async () => {
      const { askIn, buy, stripe, sync } = open();
      const address = `Ana-${crypto.randomUUID()}@b.example`;
      const { id, payAt } = await askIn(await buy());
      const session = stripe.pay(payAt, address);

      await sync(session.id);

      const [byAddress = ""] = readsOf("SELECT id, action, status, email, input");
      const [support = ""] = readsOf("SELECT id, action, status, email, page");
      const [events = ""] = readsOf("SELECT name, details, created_at FROM order_events");
      const [job = ""] = readsOf("SELECT jobs.name, jobs.status, jobs.failure");
      const paid = expect.objectContaining({ id, status: "paid" });

      expect(await run(fill(byAddress, { address: address.toLowerCase() }))).toEqual([paid]);
      expect(await run(fill(support, { "order-id": id }))).toEqual([paid]);
      expect(await run(fill(support, { "checkout-session-id": session.id }))).toEqual([paid]);

      expect(await run(fill(events, { "order-id": id }))).toEqual([
        expect.objectContaining({ name: "order.opened" }),
        expect.objectContaining({ name: "order.paid" }),
      ]);

      expect((await run(fill(job, { "order-id": id }))).length).toBeGreaterThan(0);
    });
  });
