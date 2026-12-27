import { Cause, Effect, Exit, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { liveServices } from "../../database/postgres/composition.ts";
import { withConnection } from "../../database/postgres/connect.ts";
import type { AppServices } from "../../src/server/app/services.ts";
import { Refused } from "../../src/server/business/action/action.ts";
import {
  CLAIM_LAPSE_MS,
  IdempotencyStore,
} from "../../src/server/business/idempotency/idempotency.ts";
import { postgresIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/postgres.ts";
import { MemberStore } from "../../src/server/business/members/members.ts";
import { TenantStore } from "../../src/server/business/tenants/tenants.ts";
import { TenantId, UserId } from "../../src/server/foundation/ids.ts";
import {
  inNewTenant,
  oneStep,
  postgresClient,
  writeInTenant,
} from "../../src/server/foundation/postgres.ts";
import { tenantsApiContract } from "../contracts/tenants-api.ts";
import { asSuperuser, createPostgres } from "../support/postgres.ts";

const decodeNames = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })));

const [ana, bob] = [UserId.make("ana"), UserId.make("bob")];

const by = (tenantId: TenantId) => ({ tenantId, userId: bob });

type Write = (id: TenantId) => Effect.Effect<void, Refused, AppServices | SqlClient>;

const writes: ReadonlyArray<readonly [string, Write]> = [
  [
    "any write through the wrapper",
    (id) =>
      Effect.catchTag(
        writeInTenant(
          by(id),
          { allowed: ["admin"], refuse: (code) => new Refused(code) },
          Effect.void,
        ),
        "SqlError",
        Effect.die,
      ),
  ],
  ["rename", (id) => TenantStore.use((store) => Effect.asVoid(store.rename(by(id), "Mine", 1)))],
  [
    "add",
    (id) =>
      MemberStore.use((store) =>
        store.add(by(id), { userId: UserId.make("eve"), role: "member" }, crypto.randomUUID()),
      ),
  ],
];

// With its own connection, as each request has.
const claim = (url: string, now: number) =>
  Effect.runPromise(
    IdempotencyStore.use((store) => store.claim(ana, "key-00001", "fp", now)).pipe(
      Effect.provide(Layer.provide(postgresIdempotencyStore, Layer.orDie(postgresClient(url)))),
    ),
  );

// A host may set this for every transaction that does not name its level.
describe.each(["repeatable read", "serializable"])("a role whose default is %s", (level) => {
  let database: Awaited<ReturnType<typeof createPostgres>>;

  beforeAll(async () => {
    database = await createPostgres();

    const name = new URL(database.superuser).pathname.slice(1);

    await asSuperuser(database.superuser, [
      `ALTER ROLE lugsail_app IN DATABASE ${name} SET default_transaction_isolation = '${level}'`,
    ]);
  });

  afterAll(async () => {
    await database.dispose();
  });

  const services = () => liveServices({ DB: { connectionString: database.app } });

  tenantsApiContract(() => ({
    services,
    events: async (tenantId) =>
      decodeNames(
        await withConnection(
          database.superuser,
          (sql) =>
            sql`SELECT name FROM audit_events WHERE tenant_id = ${tenantId}::uuid ORDER BY id`,
        ),
      ).map(({ name }) => name),
  }));

  const tenantOf = async (role: "owner" | "admin") => {
    const id = TenantId.make(crypto.randomUUID());

    await asSuperuser(database.superuser, [
      `WITH made AS (INSERT INTO tenants (id, name) VALUES ('${id}', 'Two') RETURNING id)
       INSERT INTO members SELECT id, 'ana', 'owner' FROM made
       UNION ALL SELECT id, 'bob', '${role}' FROM made`,
    ]);

    return id;
  };

  it("changes the level of its own transaction only", async () => {
    const levels = await Effect.runPromise(
      SqlClient.use((sql) => {
        const current = sql`SELECT current_setting('transaction_isolation') AS name`;

        return Effect.all([oneStep(sql, [current]), current]);
      }).pipe(Effect.provide(postgresClient(database.app))),
    );

    expect(levels).toEqual([[[{ name: "read committed" }]], [{ name: level }]]);
  });

  it("gives a lapsed key to one of many requests at once", async () => {
    await claim(database.app, 1_000);

    const claims = await Promise.all(
      Array.from({ length: 10 }, () => claim(database.app, 1_000 + CLAIM_LAPSE_MS)),
    );

    expect(claims.map(({ state }) => state).toSorted()).toEqual([
      "claimed",
      ...Array.from({ length: 9 }, () => "in-progress"),
    ]);
  });

  it("keeps an owner when two transactions with old snapshots each remove another one", async () => {
    const id = await tenantOf("owner");

    // Not in a wrapper, which names its level. Each stays open, so that the other one starts.
    const remove = (user: UserId): Effect.Effect<string, SqlError, SqlClient> =>
      SqlClient.use((sql) =>
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`SELECT set_config('app.tenant_id', ${id}, true)`;

            const found = yield* sql`SELECT current_setting('transaction_isolation') AS name`;

            yield* sql`SELECT pg_sleep(0.2) FROM members`;
            yield* sql`DELETE FROM members WHERE user_id = ${user}`;

            return decodeNames(found)[0]?.name ?? "";
          }),
        ),
      );

    const removals = await Promise.all(
      [ana, bob].map((user) =>
        Effect.runPromiseExit(Effect.provide(remove(user), postgresClient(database.app))),
      ),
    );

    expect(removals.filter(Exit.isSuccess)).toEqual([Exit.succeed(level)]);
  });

  it("does not make a tenant that exists, which would skip the check of the role", async () => {
    const id = await tenantOf("owner");

    const made = await Effect.runPromiseExit(
      inNewTenant(by(id), Effect.void).pipe(Effect.provide(postgresClient(database.app))),
    );

    expect(Exit.isFailure(made) && String(Cause.squash(made.cause))).toContain(
      "This tenant exists",
    );
  });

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
                write(id).pipe(
                  Effect.provide(services()),
                  Effect.provide(Layer.orDie(postgresClient(database.app))),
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
});
