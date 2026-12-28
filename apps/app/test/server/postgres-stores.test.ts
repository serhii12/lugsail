import { Effect, Layer } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { servicesOn } from "../../database/postgres/composition.ts";
import { withConnection } from "../../database/postgres/connect.ts";
import { migrate, migrationFiles } from "../../database/postgres/migrations.ts";
import { operatorOn } from "../../database/postgres/operator.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import {
  postgresIdentityStore,
  postgresSessionStore,
} from "../../src/server/business/auth/internal/stores/postgres.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { idempotencyStoreContract } from "../contracts/idempotency-store.ts";
import { identityDatabaseContract } from "../contracts/identity-database.ts";
import { identityStoreContract } from "../contracts/identity-store.ts";
import { providerSwitchContract } from "../contracts/provider-switch.ts";
import { oldSessionContract, sessionStoreContract } from "../contracts/session-store.ts";
import { signInRaceContract } from "../contracts/sign-in-races.ts";
import { signOutEveryoneContract } from "../contracts/sign-out-everyone.ts";
import { userIdConversionContract } from "../contracts/user-id-conversion.ts";
import { asSuperuser, createPostgres, duringTransaction } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

beforeAll(async () => {
  database = await createPostgres();
});

afterAll(async () => {
  await database.dispose();
});

const client = () => Layer.orDie(postgresClient(database.app));

sessionStoreContract(() => postgresSessionStore.pipe(Layer.provide(client())));

identityStoreContract(() => postgresIdentityStore.pipe(Layer.provide(client())));

const services = () => servicesOn(postgresClient(database.app));

oldSessionContract(() => ({
  services,
  run: (statement) => withConnection(database.app, (sql) => sql.unsafe<object>(statement)),
  now: "now()",
}));

providerSwitchContract(() => ({
  services,
  runAsOwner: (statement) => withConnection(database.owner, (sql) => sql.unsafe<object>(statement)),
}));

identityDatabaseContract(() => ({
  run: (statement) => withConnection(database.app, (sql) => sql.unsafe<object>(statement)),
  keepsLinksFromApp: true,
}));

signInRaceContract(() => ({
  services,
  authStores: Layer.mergeAll(postgresIdentityStore, postgresSessionStore).pipe(
    Layer.provide(client()),
  ),
}));

// Each role that a host may give the command.
describe.each(["app", "owner"] as const)("as the %s role", (role) => {
  signOutEveryoneContract(() => ({
    services,
    run: (statement) => withConnection(database.app, (sql) => sql.unsafe<object>(statement)),
    now: "now()",
    onDatabase: operatorOn(database[role]),
  }));
});

const removeSome = (atMost: number) =>
  Effect.runPromise(
    SessionStore.use((store) => store.removeSome(atMost)).pipe(
      Effect.provide(postgresSessionStore.pipe(Layer.provide(client()))),
    ),
  );

it("takes other sessions in place of those that a cleanup removes at the same moment", async () => {
  await removeSome(1_000);
  await withConnection(
    database.app,
    (sql) => sql`INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
      SELECT 'raced-' || i, 'ana', now(), now() FROM generate_series(1, 6) i`,
  );

  // The two that a step of two would pick.
  const ended = await duringTransaction(
    database.app,
    (sql) => sql`DELETE FROM sessions WHERE id_hash IN (SELECT id_hash FROM sessions LIMIT 2)`,
    [() => removeSome(2)],
  );

  expect(ended).toEqual([{ status: "fulfilled", value: 2 }]);
  expect(await removeSome(10)).toBe(2);
});

it("ends sessions within the time limit while Postgres still thinks that there are none", async () => {
  const many = 100_000;

  const add = (count: number) =>
    withConnection(
      database.app,
      (sql) => sql`INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at)
        SELECT 'unknown-' || i, 'ana', now(), now() FROM generate_series(1, ${count}::int) i`,
    );

  const clear = () => withConnection(database.app, (sql) => sql`DELETE FROM sessions`);

  // The rows that are gone keep the pages, so an ANALYZE saves that they hold nothing.
  await add(60);
  await clear();
  await withConnection(database.owner, (sql) => sql`ANALYZE sessions`);
  await add(many);

  try {
    expect(await removeSome(1_000)).toBe(1_000);
  } finally {
    await clear();
  }
}, 30_000);

idempotencyStoreContract(() => postgresIdempotencyStore.pipe(Layer.provide(client())));

// One after another on one connection, as in psql.
const runEach = (url: string, statements: string) =>
  withConnection(url, (sql) =>
    Effect.forEach(
      statements.split(";\n").filter((statement) => statement.trim() !== ""),
      (statement) => sql.unsafe<object>(statement),
    ).pipe(Effect.map((results) => results.flat())),
  );

describe("a project from before our own user IDs", () => {
  let old: Awaited<ReturnType<typeof createPostgres>>;

  beforeAll(async () => {
    old = await createPostgres();
  });

  afterAll(() => old.dispose());

  userIdConversionContract(() => ({
    services: () => servicesOn(postgresClient(old.app)),
    run: (statement) => withConnection(old.superuser, (sql) => sql.unsafe<object>(statement)),
    runAsOwner: (sql) => runEach(old.owner, sql),
    now: "now()",
    later: "now() + interval '1 day'",
    part: "postgres",
    convert: (sql) => migrate(old.owner, [...migrationFiles(), { name: "9000_user_ids.sql", sql }]),
    addTenants: (own, shared) =>
      asSuperuser(old.superuser, [
        `WITH made AS (INSERT INTO tenants (id, name, personal_of)
           VALUES ('${own}', NULL, 'old|ana'), ('${shared}', 'Shared', NULL) RETURNING id),
         joined AS (INSERT INTO members SELECT id, 'old|ana', 'owner' FROM made
           UNION ALL SELECT '${shared}', 'old|bob', 'member')
         INSERT INTO audit_events (tenant_id, user_id, name, details)
         SELECT id, 'old|ana', 'tenant.created', '{}' FROM made`,
      ]),
  }));

  it("has its row security back", async () => {
    const open = await withConnection(
      old.owner,
      (sql) => sql`SELECT relname FROM pg_class
        WHERE relname IN ('members', 'tenants', 'audit_events') AND NOT relforcerowsecurity`,
    );

    expect(open).toEqual([]);
  });
});
