import { Effect, Exit, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { servicesOn } from "../../database/postgres/composition.ts";
import { newUserId, TenantId, type UserId } from "../../src/server/foundation/ids.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { tenantsApiContract } from "../contracts/tenants-api.ts";
import {
  asSuperuser,
  auditIn,
  createPostgres,
  tablesWithoutPolicy,
  withSettings,
} from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(async () => {
  await database.dispose();
});

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })));

tenantsApiContract(() => ({
  services: () => servicesOn(postgresClient(database.app)),
  audit: auditIn(database.superuser),
}));

const run = <T>(program: Effect.Effect<T, SqlError, SqlClient>) =>
  Effect.runPromiseExit(Effect.provide(program, postgresClient(database.app)));

const namesFrom = (exit: Exit.Exit<ReadonlyArray<object>, SqlError>) =>
  Exit.isSuccess(exit) ? decodeNames(exit.value).map(({ name }) => name) : exit;

const sqlAs = (userId: UserId, statement: string) =>
  run(
    withSettings(
      { tenantId: "", userId },
      SqlClient.use((sql) => sql.unsafe(statement)),
    ),
  );

describe("what the database itself refuses, as the app role", () => {
  const A = TenantId.make(crypto.randomUUID());
  const B = TenantId.make(crypto.randomUUID());
  const OWN = TenantId.make(crypto.randomUUID());

  const [ana, bob, zoe] = [newUserId(), newUserId(), newUserId()];

  // Ana is in both tenants, so a policy that opens her own rows must not open B while she works in A.
  beforeAll(async () => {
    await asSuperuser(database.superuser, [
      `WITH made AS (INSERT INTO tenants (id, name) VALUES ('${A}', 'A'), ('${B}', 'B') RETURNING id),
            joined AS (INSERT INTO members SELECT id, '${ana}', 'owner' FROM made)
       INSERT INTO audit_events (tenant_id, user_id, name, details)
       SELECT id, '${ana}', 'tenant.created', '{}' FROM made`,
      `WITH made AS (INSERT INTO tenants (id, personal_of) VALUES ('${OWN}', '${ana}') RETURNING id)
       INSERT INTO members SELECT id, unnest(ARRAY['${ana}', '${bob}']), 'owner' FROM made`,
    ]);
  });

  const sqlIn = (tenantId: TenantId, statement: string) =>
    run(
      withSettings(
        { tenantId, userId: ana },
        SqlClient.use((sql) => sql.unsafe(statement)),
      ),
    );

  const eventBy = (agent: string) =>
    `INSERT INTO audit_events (tenant_id, user_id, name, details, agent_client_id)
     VALUES ('${A}', '${ana}', 'x', '{}', ${agent})`;

  // No WHERE on purpose: only the policies keep the tenants apart.
  const ALL = `SELECT id::text AS name FROM tenants
    UNION ALL SELECT tenant_id::text FROM members
    UNION ALL SELECT tenant_id::text FROM audit_events`;

  it("shows only the rows of the tenant, with no WHERE in the query", async () => {
    expect(namesFrom(await sqlIn(A, ALL))).toEqual([A, A, A]);
    expect(namesFrom(await sqlIn(A, "UPDATE tenants SET name = 'x' RETURNING id AS name"))).toEqual(
      [A],
    );
    expect(
      namesFrom(await sqlIn(A, `SELECT id::text AS name FROM tenants WHERE id = '${B}'`)),
    ).toEqual([]);
  });

  it("shows a user with no tenant their own rows only, and lets them write none", async () => {
    expect(namesFrom(await sqlAs(zoe, ALL))).toEqual([]);
    expect(namesFrom(await sqlAs(bob, ALL))).toEqual([OWN, OWN]);
    expect(
      namesFrom(await sqlAs(ana, "UPDATE tenants SET name = 'y' RETURNING id AS name")),
    ).toEqual([]);
  });

  it.each([
    ["the last owner to go", A, `DELETE FROM members`, "23514"],
    [
      "the user of a personal workspace to go",
      OWN,
      `DELETE FROM members WHERE user_id <> '${bob}'`,
      "23503",
    ],
    ["a change of role", A, `UPDATE members SET role = 'member'`, "42501"],
    ["another role", A, `INSERT INTO members VALUES ('${A}', 'eve', 'root')`, "23514"],
    [
      "a member of another tenant",
      A,
      `INSERT INTO members VALUES ('${B}', 'eve', 'member')`,
      "42501",
    ],
    ["a tenant to go", A, `DELETE FROM tenants`, "42501"],
    ["a changed event", A, `UPDATE audit_events SET name = 'x'`, "42501"],
    ["a deleted event", A, `DELETE FROM audit_events`, "42501"],
    [
      "a name over 80 characters",
      A,
      `UPDATE tenants SET name = repeat('a', 81) WHERE id = '${A}'`,
      "23514",
    ],
    ["software with an empty name", A, eventBy("''"), "23514"],
    ["software with a name over 512 characters", A, eventBy("repeat('a', 513)"), "23514"],
  ])("does not allow %s", async (_case, tenantId, statement, code) => {
    expect(JSON.stringify(await sqlIn(tenantId, statement))).toContain(`"code":"${code}"`);
  });

  it("keeps an owner when two transactions each remove another one", async () => {
    const id = TenantId.make(crypto.randomUUID());

    await sqlIn(
      id,
      `WITH made AS (INSERT INTO tenants (id, name) VALUES ('${id}', 'Two') RETURNING id)
       INSERT INTO members SELECT id, unnest(ARRAY['${ana}', '${bob}']), 'owner' FROM made`,
    );

    // Each stays open for a moment, so the other one starts before it commits.
    const removals = await Promise.all(
      [ana, bob].map((user) =>
        sqlIn(
          id,
          `WITH gone AS (DELETE FROM members WHERE user_id = '${user}' RETURNING user_id)
           SELECT user_id, pg_sleep(0.2) FROM gone`,
        ),
      ),
    );

    expect(removals.filter(Exit.isSuccess)).toHaveLength(1);
  });

  it("does not allow a tenant with no owner", async () => {
    const id = TenantId.make(crypto.randomUUID());
    const made = await sqlIn(id, `INSERT INTO tenants (id, name) VALUES ('${id}', 'Empty')`);

    expect(JSON.stringify(made)).toContain('"constraint":"tenants_owner"');
  });
});

it("has a forced policy on every table of a tenant", async () => {
  expect(await tablesWithoutPolicy(database.owner)).toEqual([]);

  await asSuperuser(database.owner, [
    "CREATE TABLE bare (tenant_id uuid)",
    "CREATE TABLE unforced (tenant_id uuid)",
    "ALTER TABLE unforced ENABLE ROW LEVEL SECURITY",
    "CREATE POLICY tenant ON unforced USING (true)",
    "CREATE TABLE no_policy (tenant_id uuid)",
    "ALTER TABLE no_policy ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY",
    "CREATE TABLE only_mine (tenant_id uuid, user_id text)",
    "ALTER TABLE only_mine ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY",
    `CREATE POLICY mine ON only_mine FOR SELECT USING (
       nullif(current_setting('app.tenant_id', true), '') IS NULL
       AND user_id = current_setting('app.user_id', true))`,
  ]);

  expect(await tablesWithoutPolicy(database.owner)).toEqual([
    "bare",
    "no_policy",
    "only_mine",
    "unforced",
  ]);
});
