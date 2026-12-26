import { Effect, Layer } from "effect";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { servedBy } from "../../src/server/app/door.ts";
import {
  MemberStore,
  type MemberStoreContract,
} from "../../src/server/business/members/members.ts";
import type { Tenant } from "../../src/server/business/tenants/tenants.ts";
import { codeOf } from "../support/requests.ts";
import { type Database, openApp } from "../support/tenants-app.ts";

type Change = () => Promise<void>;

const withStore = (change: (store: MemberStoreContract) => Partial<MemberStoreContract>) =>
  Layer.effect(MemberStore)(Effect.map(MemberStore, (store) => ({ ...store, ...change(store) })));

// Lets something happen between the check of the middleware and the write of the store.
const openRacing = (database: Database) => {
  const changes = new Map<string, Change>();

  const racing = withStore((store) => ({
    roleOf: (userId, tenantId) =>
      Effect.tap(store.roleOf(userId, tenantId), () => {
        const change = changes.get(tenantId);

        changes.delete(tenantId);

        return change === undefined ? Effect.void : Effect.promise(change);
      }),
  }));

  return {
    ...openApp(database, racing),
    // Runs with the next request to this tenant.
    during: (tenantId: string, change: Change) => void changes.set(tenantId, change),
  };
};

// Who may change what, on every database.
export const tenantsAccessContract = (database: () => Database) =>
  describe("access to tenants and members", () => {
    let [ana, bob, cleo, zoe] = ["", "", "", ""];

    beforeEach(() => {
      const run = crypto.randomUUID();

      [ana, bob, cleo, zoe] = [`ana-${run}`, `bob-${run}`, `cleo-${run}`, `zoe-${run}`];
    });

    const stateOf = async (
      { as, membersOf }: Pick<ReturnType<typeof openApp>, "as" | "membersOf">,
      id: string,
    ) => ({
      tenant: await (await as(ana, `/${id}`)).json<Tenant>(),
      members: await membersOf(ana, id),
      events: await database().events(id),
    });

    it("lets no token of an owner take an owner out, by any route", async () => {
      const app = openApp(database());
      const { id } = await app.create(ana);

      await app.add(ana, id, bob, "owner");

      const before = await stateOf(app, id);

      const routes = app.app.routes.filter(
        (route) =>
          route.method !== "GET" &&
          route.path.startsWith("/api/v1/tenants/:tenantId") &&
          servedBy(route) !== undefined,
      );

      const responses = await Promise.all(
        routes.flatMap(({ method, path }) =>
          [ana, bob].map((user) =>
            app.as(
              ana,
              path.replace("/api/v1/tenants/:tenantId", `/${id}`).replace(":userId", user),
              { method, json: {} },
              "token",
            ),
          ),
        ),
      );

      expect(responses.length).toBeGreaterThan(8);
      expect(responses.filter(({ ok }) => ok)).toEqual([]);
      expect(await stateOf(app, id)).toEqual(before);
    });

    it.each(["an admin", "a member", "nobody"] as const)(
      "refuses each write of an owner who became %s after the first check",
      async (now) => {
        const app = openRacing(database());
        const { as, create, add, during } = app;

        // In this one Bob stays an owner, which must not help him in the others.
        await create(bob, "Other");

        // What an admin may do too.
        const shared = [
          ["", { method: "PATCH", json: { name: "Mine", version: 1 } }],
          ["/members", { method: "POST", json: { userId: zoe, role: "member" } }],
          [`/members/${cleo}`, { method: "DELETE" }],
        ] as const;

        const forOwners = [
          ["/owners", { method: "POST", json: { userId: zoe } }],
          [`/owners/${ana}`, { method: "DELETE" }],
        ] as const;

        const writes = now === "an admin" ? forOwners : [...shared, ...forOwners];

        const codes = await Promise.all(
          writes.map(async ([path, sent]) => {
            const { id } = await create(ana);

            await add(ana, id, bob, "owner");
            await add(ana, id, cleo, "member");

            let before: Awaited<ReturnType<typeof stateOf>> | undefined;

            during(id, async () => {
              await as(ana, `/${id}/owners/${bob}`, { method: "DELETE" });

              if (now !== "nobody") {
                await add(ana, id, bob, now === "an admin" ? "admin" : "member");
              }

              before = await stateOf(app, id);
            });

            const code = await codeOf(await as(bob, `/${id}${path}`, sent));

            expect(await stateOf(app, id)).toEqual(before);

            return code;
          }),
        );

        expect(codes).toEqual(writes.map(() => (now === "nobody" ? "not-found" : "forbidden")));
      },
      // Dozens of requests, which one database at a time answers slowly on a busy machine.
      20_000,
    );

    it("lets an admin and a member leave, and never an owner", async () => {
      const { as, create, add, during, membersOf } = openRacing(database());
      const { id } = await create(ana);
      const leave = { method: "POST" };

      await add(ana, id, bob, "admin");
      await add(ana, id, cleo, "member");
      await add(ana, id, zoe, "admin");

      expect((await as(bob, `/${id}/leave`, leave, "token")).status).toBe(204);
      expect((await as(cleo, `/${id}/leave`, leave, "token")).status).toBe(204);

      during(id, async () => {
        await as(ana, `/${id}/members/${zoe}`, { method: "DELETE" });
        await add(ana, id, zoe, "owner");
      });

      // The store says no to the first one, and the gate to the second.
      expect(await codeOf(await as(zoe, `/${id}/leave`, leave))).toBe("forbidden");
      expect(await codeOf(await as(zoe, `/${id}/leave`, leave))).toBe("forbidden");
      expect(await membersOf(ana, id)).toEqual([
        { userId: ana, role: "owner" },
        { userId: zoe, role: "owner" },
      ]);
    });

    it("changes one tenant of people who share two, and never the other", async () => {
      const app = openApp(database());
      const { as, create, add } = app;
      const [acme, other] = [await create(ana), await create(ana, "Other")];

      await Promise.all(
        [acme, other].flatMap(({ id }) => [
          add(ana, id, bob, "owner"),
          add(ana, id, cleo, "member"),
        ]),
      );

      const before = await stateOf(app, other.id);
      const rename = { method: "PATCH", json: { name: "New", version: 1 } };

      expect(await codeOf(await as(cleo, `/${acme.id}`, rename))).toBe("forbidden");
      expect(await (await as(bob, `/${acme.id}`, rename)).json()).toEqual({
        ...acme,
        name: "New",
        version: 2,
      });
      await as(ana, `/${acme.id}/members/${cleo}`, { method: "DELETE" });
      await as(ana, `/${acme.id}/owners/${bob}`, { method: "DELETE" });

      expect(await stateOf(app, acme.id)).toEqual({
        tenant: { ...acme, name: "New", version: 2 },
        members: [{ userId: ana, role: "owner" }],
        events: [
          "tenant.created",
          "member.added",
          "member.added",
          "tenant.renamed",
          "member.removed",
          "member.removed",
        ],
      });
      expect(await stateOf(app, other.id)).toEqual(before);
    });

    it("adds someone when the call has no key", async () => {
      const keyless = withStore((store) => ({ add: (by, member) => store.add(by, member, null) }));
      const { create, add, membersOf } = openApp(database(), keyless);
      const { id } = await create(ana);

      expect((await add(ana, id, bob, "member")).status).toBe(201);
      expect((await add(ana, id, cleo, "member")).status).toBe(201);
      expect(await codeOf(await add(ana, id, bob, "member"))).toBe("already-member");
      expect(await membersOf(ana, id)).toHaveLength(3);
    });
  });
