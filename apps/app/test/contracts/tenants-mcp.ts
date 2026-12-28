import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { Tenant } from "../../src/server/business/tenants/tenants.ts";
import { jsonOf } from "../support/http.ts";
import { CLIENT } from "../support/idp.ts";
import { ERAS, readResult } from "../support/mcp.ts";
import { type Database, newPeople, openApp } from "../support/tenants-app.ts";

const refusedWith = (code: string) => ({ isError: true, value: { code } });

// What the MCP door does in a tenant, on every database. The gate and the stores decide, as for /api.
export const tenantsMcpContract = (database: () => Database) =>
  describe("an agent at the MCP door", () => {
    let [ana, bob, zoe] = ["", "", ""];

    beforeEach(async () => {
      [ana, bob, zoe] = await newPeople(database());
    });

    // Before the answer ends, or a database that closes with the request would lose the row.
    it.each(ERAS)(
      "changes a tenant and is named in its records, as a client of %s",
      async (era) => {
        const { tool } = openApp(database());
        const key = { idempotencyKey: crypto.randomUUID() };

        const made = await readResult(
          await tool(ana, "create_tenant", { name: "Acme", ...key }, { era }),
        );

        const tenant = { name: "Acme", version: 1, personalOf: null, role: "owner" };

        expect(made).toMatchObject({ status: 200, isError: false, value: tenant });
        expect(made.structured).toEqual(made.value);

        const { id: tenantId } = made.value;

        const renamed = await tool(
          ana,
          "rename_tenant",
          { tenantId, name: "New", version: 1 },
          { era },
        );

        expect(await readResult(renamed)).toMatchObject({ value: { name: "New", version: 2 } });
        expect(await database().audit(tenantId)).toEqual(
          ["tenant.created", "tenant.renamed"].map((name) =>
            expect.objectContaining({ name, agentClientId: CLIENT }),
          ),
        );
      },
    );

    it("makes one tenant for one key, on both doors together, and none without a key", async () => {
      const { as, tool } = openApp(database());
      const idempotencyKey = crypto.randomUUID();
      const none = await readResult(await tool(ana, "create_tenant", { name: "Acme" }));
      const wrong = await tool(ana, "create_tenant", { name: "Acme", idempotencyKey: 1 });

      expect(none).toMatchObject(refusedWith("idempotency-key-required"));
      expect(await readResult(wrong)).toMatchObject(refusedWith("idempotency-key-required"));

      const { value } = await readResult(
        await tool(ana, "create_tenant", { name: "Acme", idempotencyKey }),
      );

      const again = await as(ana, "", {
        method: "POST",
        json: { name: "Acme" },
        headers: { "idempotency-key": idempotencyKey },
      });

      const other = await tool(ana, "create_tenant", { name: "Other", idempotencyKey });

      expect(await jsonOf<Tenant>(again)).toEqual(value);
      expect(await readResult(other)).toMatchObject(refusedWith("idempotency-key-reused"));
      expect(await database().audit(value.id)).toHaveLength(1);
    });

    it("takes a name of 80 emoji, as its schema says, and refuses one more", async () => {
      const { tool } = openApp(database());

      const make = async (name: string) =>
        readResult(await tool(ana, "create_tenant", { name, idempotencyKey: crypto.randomUUID() }));

      const longest = "🦊".repeat(80);

      expect(await make(longest)).toMatchObject({ isError: false, value: { name: longest } });
      expect(await make(`${longest}🦊`)).toMatchObject(refusedWith("invalid-input"));
    });

    it("writes nothing with a token that may only read", async () => {
      const { create, tool } = openApp(database());
      const { id: tenantId } = await create(ana);
      const change = { tenantId, name: "New", version: 1 };
      const refused = await tool(ana, "rename_tenant", change, { scope: "read" });

      expect(refused.status).toBe(403);
      expect(refused.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
      expect(await database().audit(tenantId)).toHaveLength(1);

      const read = await tool(ana, "read_tenant", { tenantId }, { scope: "read" });

      expect(await readResult(read)).toMatchObject({ value: { name: "Acme", version: 1 } });
    });

    it("sees a tenant of someone else as one that is not there", async () => {
      const { create, tool } = openApp(database());
      const { id } = await create(ana);

      const answers = await Promise.all(
        [id, crypto.randomUUID()].flatMap((tenantId) => [
          tool(zoe, "read_tenant", { tenantId }),
          tool(zoe, "list_members", { tenantId }),
          tool(zoe, "rename_tenant", { tenantId, name: "New", version: 1 }),
        ]),
      );

      const results = await Promise.all(answers.map(readResult));

      expect(new Set(results.map(({ isError, value }) => `${isError} ${value.code}`))).toEqual(
        new Set(["true not-found"]),
      );
      expect(await database().audit(id)).toHaveLength(1);
    });

    it("does no more than the role of its user, and never what needs a person", async () => {
      const { add, create, tool } = openApp(database());
      const { id: tenantId } = await create(ana);

      await add(ana, tenantId, bob, "member");

      const renamed = await tool(bob, "rename_tenant", { tenantId, name: "New", version: 1 });
      const idempotencyKey = crypto.randomUUID();
      const owner = await tool(ana, "add_owner", { tenantId, userId: bob, idempotencyKey });

      expect(await readResult(renamed)).toMatchObject(refusedWith("forbidden"));
      expect(await readResult(owner)).toMatchObject(refusedWith("needs-confirmation"));
      expect(await database().audit(tenantId)).toHaveLength(2);
    });
  });
