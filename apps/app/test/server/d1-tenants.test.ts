import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { liveServices } from "../../database/d1/cloudflare/composition.ts";
import { tenantsApiContract } from "../contracts/tenants-api.ts";
import { createD1 } from "../support/d1.ts";
import { decodeAudit } from "../support/tenants-app.ts";

let database: Awaited<ReturnType<typeof createD1>>;

const statements = new Set<string>();

beforeAll(async () => {
  database = await createD1();
}, 30_000);

afterAll(async () => {
  await database.dispose();
});

const recorded = (): D1Database =>
  new Proxy(database.db, {
    get: (db, name) =>
      name === "prepare"
        ? (sql: string) => {
            statements.add(sql);

            return db.prepare(sql);
          }
        : db.batch.bind(db),
  });

tenantsApiContract(() => ({
  services: () => liveServices({ DB: recorded() }),
  audit: async (tenantId) => {
    const { results } = await database.db
      .prepare(
        "SELECT name, agent_client_id AS agentClientId FROM audit_events WHERE tenant_id = ?1 ORDER BY id",
      )
      .bind(tenantId)
      .all();

    return decodeAudit(results);
  },
}));

const TENANT_TABLE = /\b(?:FROM|INTO|UPDATE|JOIN)\s+(tenants|members|audit_events)\b/iu;

// The tenant is a parameter of a filter, or a column that is written.
const NAMES_TENANT =
  /\b(?:tenant_id|(?:t\.)?id) = \?\d|INTO (?:members|audit_events) \(tenant_id,/u;

it("names the tenant in every statement on its tables, but for the lists of one user", () => {
  const onTenants = [...statements].filter((sql) => TENANT_TABLE.test(sql));
  const open = onTenants.filter((sql) => !NAMES_TENANT.test(sql));

  expect(onTenants.length).toBeGreaterThan(10);
  // The list of a user's own tenants, and the two ways to make a tenant.
  expect(open).toHaveLength(3);
  expect(
    open.filter((sql) => !/m\.user_id = \?1|^\s*INSERT INTO tenants \(id,/u.test(sql)),
  ).toEqual([]);
});

it("checks the role in every write on them, or that the write before it took effect", () => {
  const writes = [...statements].filter((sql) =>
    /\b(?:INTO|UPDATE|DELETE FROM)\s+(?:tenants|members|audit_events)\b/iu.test(sql),
  );

  const open = writes.filter(
    (sql) => !/role IN \(SELECT value FROM json_each\(|changes\(\) = 1/u.test(sql),
  );

  expect(writes.length).toBeGreaterThan(8);
  // The two ways to make a tenant, where nobody has a role yet.
  expect(open).toHaveLength(2);
  expect(open.filter((sql) => !/^\s*INSERT INTO tenants \(id,/u.test(sql))).toEqual([]);
});

const eventBy = (agent: string) =>
  `INSERT INTO audit_events (tenant_id, user_id, name, details, agent_client_id)
   VALUES ('t1', 'ana', 'x', '{}', ${agent})`;

describe("what the database itself refuses", () => {
  beforeAll(async () => {
    await database.db.batch([
      database.db.prepare("INSERT INTO tenants (id, name) VALUES ('t1', 'A')"),
      database.db.prepare("INSERT INTO members VALUES ('t1', 'ana', 'owner')"),
      database.db.prepare("INSERT INTO tenants (id, personal_of) VALUES ('t2', 'ana')"),
      database.db.prepare(
        "INSERT INTO members VALUES ('t2', 'ana', 'owner'), ('t2', 'bob', 'owner')",
      ),
      database.db.prepare(
        "INSERT INTO audit_events (tenant_id, user_id, name, details) VALUES ('t1', 'ana', 'a', '{}')",
      ),
    ]);
  });

  it.each([
    ["the last owner to go", "DELETE FROM members WHERE tenant_id = 't1'", "needs an owner"],
    [
      "the user of a personal workspace to go",
      "DELETE FROM members WHERE tenant_id = 't2' AND user_id = 'ana'",
      "Nobody leaves",
    ],
    ["a change of role", "UPDATE members SET role = 'member'", "never changes"],
    ["another role", "INSERT INTO members VALUES ('t1', 'eve', 'root')", "CHECK"],
    ["a tenant to go", "DELETE FROM tenants WHERE id = 't1'", "never removed"],
    ["a changed event", "UPDATE audit_events SET name = 'x'", "never changes"],
    ["a deleted event", "DELETE FROM audit_events", "never removed"],
    [
      "a name over 80 characters",
      "INSERT INTO tenants (id, name) VALUES ('t3', printf('%.*c', 81, 'a'))",
      "CHECK",
    ],
    ["software with an empty name", eventBy("''"), "CHECK"],
    ["software with a name over 512 characters", eventBy("printf('%.*c', 513, 'a')"), "CHECK"],
  ])("does not allow %s", async (_case, statement, reason) => {
    await expect(database.db.prepare(statement).run()).rejects.toThrow(reason);
  });
});
