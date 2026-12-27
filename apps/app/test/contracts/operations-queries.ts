import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ownTimes } from "../support/own-time.ts";
import type { openPurchases } from "../support/purchases.ts";
import type { ShopParts } from "../support/shop.ts";

type Rows = ReadonlyArray<object>;

// One command after the other, on one connection. Gives the rows of each.
type Run = (statements: ReadonlyArray<string>) => Promise<ReadonlyArray<Rows>>;

const GUIDE = readFileSync(join(import.meta.dirname, "../../../../docs/operations.md"), "utf8");

interface Tools {
  // Finds the commands for this database in the guide.
  readonly inGuide: RegExp;
  // How many commands the guide has for this database, so that none gets lost. Without the one that ends
  // connections, because the guide of the template has it for each host.
  readonly commands: number;
  readonly open: (parts: Pick<ShopParts, "sendMail">) => ReturnType<typeof openPurchases>;
  // Each role that an owner may use for the commands about one user.
  readonly roles: Readonly<Record<string, Run>>;
  // The one that sees every row, as the admin of the database does.
  readonly admin: Run;
  // In one transaction, past every policy.
  readonly seed: Run;
  // This moment, as the database keeps it.
  readonly now: string;
}

const fill = (statement: string, values: Readonly<Record<string, string>>): string =>
  statement.replaceAll(/<([a-z-]+)>/gu, (_hole, name: string) => values[name] ?? `no ${name}`);

// Mails are refused for good, so every job keeps the address that it was for.
const refusing = {
  sendMail: async () => Response.json({ name: "validation_error" }, { status: 422 }),
};

const ISSUER = "https://idp.example/";

const quote = (values: ReadonlyArray<string>) => values.map((value) => `'${value}'`).join(", ");

// Ana owns a team and added Bob to it. Bob has a team of his own.
const openTwoPeople = async ({ seed, now }: Tools) => {
  const [ana, bob] = [crypto.randomUUID(), crypto.randomUUID()];
  const [ofAna, ofBob] = [crypto.randomUUID(), crypto.randomUUID()];
  const added = JSON.stringify({ userId: bob, role: "member" });

  const event = (tenant: string, user: string, name: string, details: string) =>
    `INSERT INTO audit_events (tenant_id, user_id, name, details) VALUES (${quote([tenant, user, name, details])})`;

  await seed([
    `INSERT INTO tenants (id, name) VALUES ('${ofAna}', 'Team of ${ana}'), ('${ofBob}', 'Team of ${bob}')`,
    `INSERT INTO members (tenant_id, user_id, role) VALUES (${quote([ofAna, ana, "owner"])}), (${quote([ofBob, bob, "owner"])}), (${quote([ofAna, bob, "member"])})`,
    event(ofAna, ana, "tenant.created", "{}"),
    event(ofAna, ana, "member.added", added),
    event(ofBob, bob, "tenant.renamed", "{}"),
    ...[ana, bob].flatMap((user) => [
      `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at) VALUES ('hash-${user}', '${user}', ${now}, ${now})`,
      `INSERT INTO idempotency_keys (user_id, request_key, fingerprint, claim_id, claimed_at, body) VALUES (${quote([user, "key", "print", crypto.randomUUID()])}, ${now}, 'answer for ${user}')`,
      `INSERT INTO identities (issuer, subject, user_id) VALUES (${quote([ISSUER, `at-idp-${user}`, user])})`,
    ]),
  ]);

  return { ana, bob };
};

export const operationsContract = (tools: Tools) =>
  describe("the commands of the operations guide", () => {
    const { admin, commands, inGuide, open, roles } = tools;

    // Each block of commands, as an owner copies it.
    const blocks = [...GUIDE.matchAll(inGuide)].map(([, block = ""]) =>
      block
        .replaceAll(String.raw`\"`, '"')
        .split(/;\n/u)
        .map((statement) => statement.replace(/;$/u, "")),
    );

    const everything = blocks.flat();
    const all = everything.filter((statement) => !statement.includes("terminate_backend"));

    ownTimes();

    afterEach(() => {
      vi.restoreAllMocks();
    });

    // The one command that has this text.
    const withText = (text: string): string => {
      const found = all.filter((statement) => statement.includes(text));

      expect(found).toHaveLength(1);

      return found[0] ?? "";
    };

    const runOne = async (statement: string, values: Readonly<Record<string, string>>) =>
      (await admin([fill(statement, values)]))[0];

    // All that the guide runs for one user: the blocks up to the one about what others did.
    const aboutUser = blocks.filter((block) => {
      const text = block.join("\n");

      return text.includes("'<user-id>'") && !text.includes("user_id <> '<user-id>'");
    });

    it("are all there, and run on the newest schema", async () => {
      expect(all).toHaveLength(commands);
      expect(await admin(all.map((statement) => fill(statement, {})))).toHaveLength(commands);

      // To end a connection would hit the tests beside this one, so the database only plans that.
      const ending = everything.filter((statement) => !all.includes(statement));

      await Promise.all(ending.map((statement) => admin([`EXPLAIN ${statement}`])));
    });

    it.each(Object.keys(roles))(
      "show a user their own rows and nobody else's, as %s",
      async (role) => {
        const { ana, bob } = await openTwoPeople(tools);
        const run = roles[role] ?? admin;

        const shown = async (user: string) => {
          const found = await run(aboutUser.flat().map((each) => fill(each, { "user-id": user })));

          return found.flat().filter((row) => !("set_config" in row));
        };

        const mine = await shown(ana);

        expect(mine).toEqual([
          { name: `Team of ${ana}`, role: "owner" },
          expect.objectContaining({ name: "tenant.created" }),
          expect.objectContaining({ name: "member.added" }),
          expect.objectContaining({ last_seen_at: expect.anything() }),
          expect.objectContaining({ body: `answer for ${ana}` }),
          { issuer: ISSUER, subject: `at-idp-${ana}` },
        ]);
        expect(JSON.stringify(mine)).not.toMatch(
          new RegExp(`(?:Team of|answer for|at-idp-) ?${bob}`, "u"),
        );

        const theirs = await shown(bob);

        expect(theirs).toHaveLength(6);
        expect(JSON.stringify(theirs)).not.toContain(`at-idp-${ana}`);
        expect(JSON.stringify(theirs)).not.toContain(`answer for ${ana}`);
        expect(JSON.stringify(theirs)).not.toContain("tenant.created");
      },
    );

    it("show what others did to a user, and only that", async () => {
      const { ana, bob } = await openTwoPeople(tools);
      const byOthers = withText("user_id <> '<user-id>'");

      expect(await runOne(byOthers, { "user-id": bob })).toEqual([
        expect.objectContaining({ name: "member.added" }),
      ]);
      expect(await runOne(byOthers, { "user-id": ana })).toEqual([]);
    });

    it("tell the orders of an address from those of another buyer who only named it", async () => {
      const { askIn, buy, runJobs, stripe, sync } = open(refusing);
      const mark = crypto.randomUUID().slice(0, 8);
      const [ana, bob] = [`Ana-${mark}@b.example`, `bob-${mark}@b.example`];

      const order = async (email: string, text: string) => {
        const { id, payAt } = await askIn(await buy(undefined, { text }));

        await sync(stripe.pay(payAt, email).id);

        return id;
      };

      const own = await order(ana, "hello");
      const naming = await order(bob, ana);

      await order(bob, "hello");
      await runJobs();

      const address = ana.toLowerCase();
      const orders = await runOne(withText("'only names it'"), { address });

      expect(orders).toHaveLength(2);
      expect(orders).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: own, email: ana, why: "paid by this address" }),
          expect.objectContaining({ id: naming, email: bob, why: "only names it" }),
        ]),
      );

      const steps = (await runOne(withText("'look who it is for'"), { address })) ?? [];
      const whose = new Set(steps.map((row) => ("why" in row ? row.why : undefined)));

      expect(whose).toEqual(new Set(["paid by this address", "look who it is for"]));

      // A step of another buyer's order is never called theirs.
      const ofBob = steps.filter((row) => JSON.stringify(row).includes(bob));

      expect(ofBob.length).toBeGreaterThan(0);
      expect(ofBob).toEqual(
        ofBob.map(() => expect.objectContaining({ why: "look who it is for" })),
      );
    });

    it("find an order, its events and its jobs, by the ID and by the session", async () => {
      const { askIn, buy, resendLinks, stripe, sync } = open({});
      const address = `ana-${crypto.randomUUID()}@b.example`;
      const { id, payAt } = await askIn(await buy());
      const session = stripe.pay(payAt, address);

      await sync(session.id);
      await resendLinks(address);

      const find = withText("OR checkout_session_id =");
      const paid = [expect.objectContaining({ id, status: "paid", email: address })];

      expect(await runOne(find, { "order-id": id })).toEqual(paid);
      expect(await runOne(find, { "checkout-session-id": session.id })).toEqual(paid);
      expect(await runOne(withText("FROM order_events"), { "order-id": id })).toEqual([
        expect.objectContaining({ name: "order.opened" }),
        expect.objectContaining({ name: "order.paid" }),
      ]);
      expect(await runOne(withText("jobs.run_after"), { "order-id": id })).toContainEqual(
        expect.objectContaining({ name: "make_result", step: "make" }),
      );
      expect(await runOne(withText("'send_order_links'"), { address })).toHaveLength(1);
    });
  });
