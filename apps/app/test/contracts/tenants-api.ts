import { Effect, Layer } from "effect";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import type { SignIn } from "../../src/server/business/action/action.ts";
import { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import type { Member } from "../../src/server/business/members/members.ts";
import type { Tenant } from "../../src/server/business/tenants/tenants.ts";
import { codeOf, requestsTo, type Sent } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

export interface Database {
  readonly services: ServicesFactory;
  // The names of the audit events of a tenant, oldest first.
  readonly events: (tenantId: string) => Promise<ReadonlyArray<string>>;
}

// As if every claim had lapsed or expired, so each request runs, also a repeated one.
const forgetsKeys = Layer.succeed(IdempotencyStore)({
  claim: () => Effect.sync(() => ({ state: "claimed", claimId: crypto.randomUUID() })),
  complete: () => Effect.void,
  release: () => Effect.void,
});

const statusesOf = (responses: ReadonlyArray<Response>) =>
  responses.map(({ status }) => status).toSorted((a, b) => a - b);

const openApp = (
  database: Database,
  more: Layer.Layer<never> | Layer.Layer<IdempotencyStore> = Layer.empty,
) => {
  const { dependencies, idp } = testApp();
  const services: ServicesFactory = (env) => Layer.merge(database.services(env), more);
  const { send, signedIn } = requestsTo(createApp({ ...dependencies, services }), idp);

  const signIns = new Map<string, ReturnType<typeof signedIn>>();

  // One sign-in for each person, so that requests at once really start together.
  const credentials = (user: string, how: SignIn) => {
    const found = signIns.get(user + how) ?? signedIn(user, how);

    signIns.set(user + how, found);

    return found;
  };

  const as = async (user: string, path: string, sent: Sent = {}, how: SignIn = "session") =>
    send(`/api/v1/tenants${path}`, {
      ...sent,
      headers: {
        "idempotency-key": crypto.randomUUID(),
        ...sent.headers,
        ...(await credentials(user, how)),
      },
    });

  const create = async (user: string, name = "Acme"): Promise<Tenant> =>
    (await as(user, "", { method: "POST", json: { name } }, "token")).json<Tenant>();

  const add = (by: string, id: string, userId: string, role: Member["role"]) =>
    role === "owner"
      ? as(by, `/${id}/owners`, { method: "POST", json: { userId } })
      : as(by, `/${id}/members`, { method: "POST", json: { userId, role } }, "token");

  const membersOf = async (by: string, id: string) =>
    (await (await as(by, `/${id}/members`)).json<{ members: ReadonlyArray<Member> }>()).members;

  const tenantsOf = async (user: string) =>
    (await (await as(user, "", {}, "token")).json<{ tenants: ReadonlyArray<Tenant> }>()).tenants;

  return { as, create, add, credentials, membersOf, tenantsOf, signedIn };
};

// Real requests through the whole app. Every database gets the same ones. `database` is read late,
// because a real one is opened in beforeAll.
export const tenantsApiContract = (database: () => Database) =>
  describe("tenants and members", () => {
    let [ana, bob, cleo, zoe] = ["", "", "", ""];

    // New people for each test, so the tests share a database but no rows.
    beforeEach(() => {
      const run = crypto.randomUUID();

      [ana, bob, cleo, zoe] = [`ana-${run}`, `bob-${run}`, `cleo-${run}`, `zoe-${run}`];
    });

    it("shares a tenant between two people, and hides it from a third", async () => {
      const { as, create, add, membersOf, tenantsOf } = openApp(database());
      const acme = await create(ana);
      const other = await create(zoe, "Other");

      expect(acme).toMatchObject({ name: "Acme", version: 1, personal: false, role: "owner" });
      expect((await add(ana, acme.id, bob, "member")).status).toBe(201);

      expect(await tenantsOf(bob)).toEqual([{ ...acme, role: "member" }]);
      expect(await (await as(bob, `/${acme.id}`)).json()).toEqual({ ...acme, role: "member" });
      expect(await membersOf(bob, acme.id)).toEqual([
        { userId: ana, role: "owner" },
        { userId: bob, role: "member" },
      ]);

      expect(await tenantsOf(zoe)).toEqual([other]);
      expect(await membersOf(zoe, other.id)).toEqual([{ userId: zoe, role: "owner" }]);
      expect((await as(zoe, `/${acme.id}`)).status).toBe(404);
      expect((await as(zoe, `/${acme.id}/members`)).status).toBe(404);
    });

    it("lets only an owner add or remove an owner, and only in person", async () => {
      const { as, create, add, membersOf } = openApp(database());
      const { id } = await create(ana);
      const remove = { method: "DELETE" };

      await add(ana, id, bob, "admin");

      expect((await add(bob, id, cleo, "owner")).status).toBe(403);
      expect((await as(bob, `/${id}/owners/${ana}`, remove)).status).toBe(403);
      expect(await codeOf(await as(bob, `/${id}/members/${ana}`, remove))).toBe("is-owner");
      expect(await codeOf(await as(ana, `/${id}/owners/${bob}`, remove))).toBe("not-found");

      const bySoftware = await as(
        ana,
        `/${id}/owners`,
        { method: "POST", json: { userId: cleo } },
        "token",
      );

      expect(await codeOf(bySoftware)).toBe("needs-confirmation");
      expect((await add(ana, id, cleo, "owner")).status).toBe(201);
      expect((await as(cleo, `/${id}/owners/${ana}`, remove)).status).toBe(204);
      expect(await membersOf(cleo, id)).toEqual([
        { userId: bob, role: "admin" },
        { userId: cleo, role: "owner" },
      ]);
    });

    it("records each change once, and nothing for a refusal", async () => {
      const { as, create, add } = openApp(database());
      const { id } = await create(ana);
      const rename = { method: "PATCH", json: { name: "New", version: 1 } };

      await as(ana, `/${id}`, rename);
      expect(await codeOf(await as(ana, `/${id}`, rename))).toBe("version-conflict");
      await add(ana, id, bob, "admin");
      expect(await codeOf(await add(ana, id, bob, "member"))).toBe("already-member");
      await as(ana, `/${id}/members/${bob}`, { method: "DELETE" });
      expect((await as(ana, `/${id}/members/${bob}`, { method: "DELETE" })).status).toBe(404);
      await add(ana, id, cleo, "member");
      await as(cleo, `/${id}/leave`, { method: "POST" });
      expect(await codeOf(await as(ana, `/${id}/leave`, { method: "POST" }))).toBe("last-owner");

      expect(await (await as(ana, `/${id}`)).json()).toMatchObject({ name: "New", version: 2 });
      expect(await database().events(id)).toEqual([
        "tenant.created",
        "tenant.renamed",
        "member.added",
        "member.removed",
        "member.added",
        "member.left",
      ]);
    });

    it("lets one of two renames of the same version win", async () => {
      const { as, create } = openApp(database());
      const { id } = await create(ana);

      const responses = await Promise.all(
        ["One", "Two"].map((name) =>
          as(ana, `/${id}`, { method: "PATCH", json: { name, version: 1 } }, "token"),
        ),
      );

      expect(statusesOf(responses)).toEqual([200, 409]);
      expect(await (await as(ana, `/${id}`)).json()).toMatchObject({ version: 2 });
      expect(await database().events(id)).toEqual(["tenant.created", "tenant.renamed"]);
    });

    it("keeps an owner when the last two leave at once", async () => {
      const { as, create, add, membersOf } = openApp(database());
      const { id } = await create(ana);

      await add(ana, id, bob, "owner");
      await add(ana, id, cleo, "member");

      const responses = await Promise.all(
        [ana, bob].map((user) => as(user, `/${id}/leave`, { method: "POST" }, "token")),
      );

      expect(statusesOf(responses)).toEqual([204, 409]);
      expect((await membersOf(cleo, id)).map(({ role }) => role).toSorted()).toEqual([
        "member",
        "owner",
      ]);
    });

    it("lets one of two owners who remove each other win, also with a third one", async () => {
      const { create, add, credentials, membersOf, as } = openApp(database());
      const { id } = await create(ana);

      await add(ana, id, bob, "owner");
      await add(ana, id, cleo, "owner");
      await Promise.all([ana, bob].map((user) => credentials(user, "session")));

      const responses = await Promise.all([
        as(ana, `/${id}/owners/${bob}`, { method: "DELETE" }),
        as(bob, `/${id}/owners/${ana}`, { method: "DELETE" }),
      ]);

      expect(statusesOf(responses)).toEqual([204, 404]);
      expect(await membersOf(cleo, id)).toHaveLength(2);
    });

    it("makes one tenant for one key, also when the gate forgot the key", async () => {
      const { as, create, tenantsOf } = openApp(database(), forgetsKeys);
      const headers = { "idempotency-key": crypto.randomUUID() };

      const make = (name: string) =>
        as(ana, "", { method: "POST", json: { name }, headers }, "token");

      const responses = await Promise.all([make("Acme"), make("Acme")]);

      responses.push(await make("Acme"));

      const [made] = await tenantsOf(ana);

      expect(statusesOf(responses)).toEqual([201, 201, 201]);
      expect(await Promise.all(responses.map((response) => response.json()))).toEqual([
        made,
        made,
        made,
      ]);
      expect(await database().events(made?.id ?? "")).toEqual(["tenant.created"]);
      expect(await codeOf(await make("Other"))).toBe("idempotency-key-reused");

      await create(ana, "Second");
      expect(await tenantsOf(ana)).toHaveLength(2);
    });

    it("adds someone once for one key, also after they were removed", async () => {
      const { as, create, membersOf } = openApp(database(), forgetsKeys);
      const [acme, other] = [await create(ana), await create(ana, "Other")];
      const headers = { "idempotency-key": crypto.randomUUID() };

      const add = (id: string, role = "member") =>
        as(
          ana,
          `/${id}/members`,
          { method: "POST", json: { userId: bob, role }, headers },
          "token",
        );

      expect(statusesOf(await Promise.all([add(acme.id), add(acme.id)]))).toEqual([201, 201]);
      expect(await codeOf(await add(acme.id, "admin"))).toBe("idempotency-key-reused");
      expect(await codeOf(await add(other.id))).toBe("idempotency-key-reused");

      await as(ana, `/${acme.id}/members/${bob}`, { method: "DELETE" }, "token");

      expect(await (await add(acme.id)).json()).toEqual({ userId: bob, role: "member" });
      expect(await membersOf(ana, acme.id)).toEqual([{ userId: ana, role: "owner" }]);
      expect(await database().events(acme.id)).toEqual([
        "tenant.created",
        "member.added",
        "member.removed",
      ]);
    });

    it("makes one personal workspace at the first sign-in, which its user never leaves", async () => {
      const { as, add, signedIn, tenantsOf } = openApp(database());

      await Promise.all([signedIn(ana, "session"), signedIn(ana, "session")]);

      const mine = await tenantsOf(ana);
      const id = mine[0]?.id ?? "";

      expect(mine).toEqual([{ id, name: null, version: 1, personal: true, role: "owner" }]);
      expect(await database().events(id)).toEqual(["tenant.created"]);

      await add(ana, id, bob, "owner");

      const responses = [
        await as(ana, `/${id}/leave`, { method: "POST" }),
        await as(bob, `/${id}/owners/${ana}`, { method: "DELETE" }),
      ];

      expect(await Promise.all(responses.map(codeOf))).toEqual([
        "personal-workspace",
        "personal-workspace",
      ]);
      expect(await tenantsOf(bob)).toContainEqual(expect.objectContaining({ id, personal: false }));
    });

    it("refuses a wrong value before the database sees it", async () => {
      const { as, create } = openApp(database());
      const { id } = await create(ana);

      const post = (path: string, json: Record<string, string>) =>
        as(ana, path, { method: "POST", json }, "token");

      const responses = await Promise.all([
        post("", { name: " " }),
        post("", { name: "a\u0000b" }),
        post(`/${id}/members`, { userId: "a\u0000b", role: "member" }),
        as(ana, "?after=not-an-id"),
        as(ana, "?limit=many"),
        as(ana, "?limit=1&limit=2"),
        as(ana, "?owner=true"),
      ]);

      expect(responses.map(({ status }) => status)).toEqual(Array(7).fill(422));
      expect((await as(ana, `/${id}/members/a%00b`, { method: "DELETE" })).status).toBe(404);
    });

    it("gives a list in pages that miss nobody", async () => {
      const { as, create, add, membersOf, tenantsOf } = openApp(database());
      const { id } = await create(ana);

      await create(ana, "Second");
      await create(ana, "Third");
      await Promise.all([bob, cleo, zoe].map((user) => add(ana, id, user, "member")));

      interface Page {
        readonly members?: ReadonlyArray<object>;
        readonly tenants?: ReadonlyArray<object>;
        readonly next: string | null;
      }

      const walk = async (path: string, after = ""): Promise<ReadonlyArray<object>> => {
        const response = await as(ana, `${path}?limit=2${after}`, {}, "token");
        const { members, tenants, next } = await response.json<Page>();
        const page = members ?? tenants ?? [];

        return next === null
          ? [page]
          : [page, ...(await walk(path, `&after=${encodeURIComponent(next)}`))];
      };

      const everyone = await membersOf(ana, id);
      const mine = await tenantsOf(ana);

      expect(everyone).toHaveLength(4);
      expect(await walk(`/${id}/members`)).toEqual([everyone.slice(0, 2), everyone.slice(2)]);
      expect(await walk("")).toEqual([mine.slice(0, 2), mine.slice(2)]);
    });
  });
