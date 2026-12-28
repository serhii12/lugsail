import { beforeEach, describe, expect, it } from "vite-plus/test";

import { jsonOf } from "../support/http.ts";
import { readResult } from "../support/mcp.ts";
import { type Database, newPeople, openApp } from "../support/tenants-app.ts";

const HALF = "\u{D800}";

const REFUSED = { code: "invalid-input", errors: [{ field: "name", code: "invalid" }] };

// An emoji is a pair of two halves in JavaScript. One half alone is no text, and no database can keep it.
export const tenantsTextContract = (database: () => Database) =>
  describe("a name with half of a pair", () => {
    let ana = "";

    beforeEach(async () => {
      [ana] = await newPeople(database());
    });

    it.each([
      ["at the end", `${"a".repeat(79)}${HALF}`],
      ["in the middle", `a${HALF}b`],
      ["alone", HALF],
    ])("is refused at both doors and writes nothing: %s", async (_where, name) => {
      const { as, create, credentials, tenantsOf, tool } = openApp(database());
      const { id } = await create(ana, "🦊");

      // The first sign-in in a browser makes a personal workspace.
      await credentials(ana, "session");

      const before = await tenantsOf(ana);
      const change = { name, version: 1 };

      const answers = [
        await as(ana, "", { method: "POST", json: { name } }, "token"),
        await as(ana, `/${id}`, { method: "PATCH", json: change }),
      ];

      const results = [
        await tool(ana, "create_tenant", { name, idempotencyKey: crypto.randomUUID() }),
        await tool(ana, "rename_tenant", { tenantId: id, ...change }),
      ];

      expect(answers.map(({ status }) => status)).toEqual([422, 422]);
      expect(await Promise.all(answers.map((answer) => jsonOf<object>(answer)))).toMatchObject([
        REFUSED,
        REFUSED,
      ]);
      expect(await Promise.all(results.map(readResult))).toMatchObject([
        { isError: true, value: REFUSED },
        { isError: true, value: REFUSED },
      ]);

      expect(before).toContainEqual(expect.objectContaining({ id, name: "🦊", version: 1 }));
      expect(await tenantsOf(ana)).toEqual(before);
      expect(await database().audit(id)).toHaveLength(1);
    });
  });
