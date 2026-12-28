import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { Action } from "../../src/server/business/action/action.ts";
import { actions as memberActions } from "../../src/server/business/members/members.ts";
import {
  actions as tenantActions,
  type Tenant,
} from "../../src/server/business/tenants/tenants.ts";
import { jsonOf } from "../support/http.ts";
import { CLIENT } from "../support/idp.ts";
import type { Sent, SignIn } from "../support/requests.ts";
import { type Database, newPeople, openApp } from "../support/tenants-app.ts";

type Row = Awaited<ReturnType<Database["audit"]>>[number];

const by =
  (agentClientId: string | null) =>
  (name: string): Row =>
    expect.objectContaining({ name, agentClientId });

const post = (json: Readonly<Record<string, string>>): Sent => ({ method: "POST", json });

const REMOVE: Sent = { method: "DELETE" };

const recording = (actions: Readonly<Record<string, Action>>) =>
  Object.values(actions).flatMap(({ name, records }) => (records === undefined ? [] : [name]));

// What the records say of software that works in a tenant, on every database.
export const tenantsSoftwareContract = (database: () => Database) =>
  describe("software in a tenant", () => {
    let [ana, bob, cleo, zoe] = ["", "", "", ""];

    beforeEach(async () => {
      [ana, bob, cleo, zoe] = await newPeople(database());
    });

    // Every action that records, in an order that works, with the user who calls it.
    const callsOn = (id: string): ReadonlyArray<readonly [string, string, string, Sent]> => [
      ["rename_tenant", ana, `/${id}`, { method: "PATCH", json: { name: "New", version: 1 } }],
      ["add_member", ana, `/${id}/members`, post({ userId: bob, role: "admin" })],
      ["remove_member", ana, `/${id}/members/${bob}`, REMOVE],
      ["add_member", ana, `/${id}/members`, post({ userId: cleo, role: "member" })],
      ["leave_tenant", cleo, `/${id}/leave`, { method: "POST" }],
      ["add_owner", ana, `/${id}/owners`, post({ userId: zoe })],
      ["remove_owner", ana, `/${id}/owners/${zoe}`, REMOVE],
    ];

    it("is named in the row of each change, and a person in a browser is not", async () => {
      const { as } = openApp(database());

      const rowsOf = async (how: SignIn) => {
        const { id } = await jsonOf<Tenant>(await as(ana, "", post({ name: "Acme" }), how));

        await callsOn(id).reduce<Promise<unknown>>(
          (before, [, user, path, sent]) => before.then(() => as(user, path, sent, how)),
          Promise.resolve(),
        );

        return database().audit(id);
      };

      const names = [
        "tenant.created",
        "tenant.renamed",
        "member.added",
        "member.removed",
        "member.added",
        "member.left",
      ];

      // Software may not add or remove an owner, so it leaves no row there.
      expect(await rowsOf("token")).toEqual(names.map(by(CLIENT)));
      expect(await rowsOf("session")).toEqual(
        [...names, "member.added", "member.removed"].map(by(null)),
      );

      // A new action that records needs a call here.
      expect(new Set(["create_tenant", ...callsOn("").map(([name]) => name)])).toEqual(
        new Set([...recording(tenantActions), ...recording(memberActions)]),
      );
    });

    it("may have the longest name that a token can give", async () => {
      const { asClient } = openApp(database());
      const longest = `https://agents.example/${"a".repeat(489)}`;
      const { id } = await jsonOf<Tenant>(await asClient(longest, ana, "", post({ name: "Acme" })));

      expect(longest).toHaveLength(512);
      expect(await database().audit(id)).toEqual([by(longest)("tenant.created")]);
    });
  });
