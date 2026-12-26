import { Effect, Exit, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { withConnection } from "../../database/postgres/connect.ts";
import type { Services } from "../../src/server/app/services.ts";
import type { Refused } from "../../src/server/business/action/action.ts";
import { MemberStore } from "../../src/server/business/members/members.ts";
import { TenantStore } from "../../src/server/business/tenants/tenants.ts";
import { TenantId, UserId } from "../../src/server/foundation/ids.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { tenantsApiContract } from "../contracts/tenants-api.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

// A host may set this for every transaction that does not name its level.
beforeAll(async () => {
  database = await createPostgres();

  await withConnection(database.owner, (sql) =>
    Effect.asVoid(
      sql`ALTER DATABASE ${sql(new URL(database.owner).pathname.slice(1))}
          SET default_transaction_isolation = 'repeatable read'`,
    ),
  );
});

afterAll(async () => {
  await database.dispose();
});

const services = () => liveServices({ DB: { connectionString: database.app } });

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })));

tenantsApiContract(() => ({
  services,
  events: async (tenantId) =>
    decodeNames(
      await withConnection(
        database.superuser,
        (sql) => sql`SELECT name FROM audit_events WHERE tenant_id = ${tenantId}::uuid ORDER BY id`,
      ),
    ).map(({ name }) => name),
}));

const [ana, bob] = [UserId.make("ana"), UserId.make("bob")];

const tenantOf = async (role: "owner" | "admin") => {
  const id = TenantId.make(crypto.randomUUID());

  await asSuperuser(database.superuser, [
    `WITH made AS (INSERT INTO tenants (id, name) VALUES ('${id}', 'Two') RETURNING id)
     INSERT INTO members SELECT id, 'ana', 'owner' FROM made
     UNION ALL SELECT id, 'bob', '${role}' FROM made`,
  ]);

  return id;
};

it("keeps an owner when two transactions with old snapshots each remove another one", async () => {
  const id = await tenantOf("owner");

  // Not in `inTenant`, which names its level. Each stays open, so that the other one starts.
  const remove = (user: UserId): Effect.Effect<string, SqlError, SqlClient> =>
    SqlClient.use((sql) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`SELECT set_config('app.tenant_id', ${id}, true)`;

          const level = yield* sql`SELECT current_setting('transaction_isolation') AS name`;

          yield* sql`SELECT pg_sleep(0.2) FROM members`;
          yield* sql`DELETE FROM members WHERE user_id = ${user}`;

          return decodeNames(level)[0]?.name ?? "";
        }),
      ),
    );

  const removals = await Promise.all(
    [ana, bob].map((user) =>
      Effect.runPromiseExit(Effect.provide(remove(user), postgresClient(database.app))),
    ),
  );

  expect(removals.filter(Exit.isSuccess)).toEqual([Exit.succeed("repeatable read")]);
});

const by = (tenantId: TenantId) => ({ tenantId, userId: bob });

type Write = (id: TenantId) => Effect.Effect<void, Refused, Services>;

const writes: ReadonlyArray<readonly [string, Write]> = [
  ["rename", (id) => TenantStore.use((store) => Effect.asVoid(store.rename(by(id), "Mine", 1)))],
  [
    "add",
    (id) =>
      MemberStore.use((store) =>
        store.add(by(id), { userId: UserId.make("eve"), role: "member" }, crypto.randomUUID()),
      ),
  ],
];

it.each(writes)(
  "makes %s wait for a removal that is not committed yet, and then refuses",
  async (_name, write) => {
    const id = await tenantOf("admin");

    const written = await withConnection(database.superuser, (sql) =>
      Effect.gen(function* () {
        const other = yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`SELECT 1 FROM tenants WHERE id = ${id} FOR NO KEY UPDATE`;
            yield* sql`DELETE FROM members WHERE tenant_id = ${id} AND user_id = 'bob'`;

            const request = { isDone: false };

            const running = Effect.runPromiseExit(
              Effect.provide(write(id), services()).pipe(
                Effect.ensuring(Effect.sync(() => (request.isDone = true))),
              ),
            );

            const waiting = sql`SELECT 1 FROM pg_locks
            WHERE NOT granted AND pg_backend_pid() = ANY (pg_blocking_pids(pid))`;

            while (!request.isDone && (yield* waiting).length === 0) {
              yield* Effect.sleep("10 millis");
            }

            return { running };
          }),
        );

        return yield* Effect.promise(() => other.running);
      }),
    );

    expect(JSON.stringify(written)).toContain('"not-found"');
  },
);
