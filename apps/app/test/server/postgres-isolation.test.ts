import { randomUUID } from "node:crypto";

import { Cause, Effect, Exit, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import {
  newUserId,
  TenantId,
  type ClientId,
  type TenantScope,
  type UserId,
} from "../../src/server/foundation/ids.ts";
import {
  asUser,
  inTenant,
  inNewTenant,
  oneStep,
  postgresClient,
} from "../../src/server/foundation/postgres.ts";
import { createPostgres, withSettings } from "../support/postgres.ts";

let database: Awaited<ReturnType<typeof createPostgres>>;

const A = TenantId.make(randomUUID());
const B = TenantId.make(randomUUID());
const ANA = newUserId();

const POLICY = "tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid";

// What a tenant table looks like. No real one exists yet.
const NOTES = [
  "CREATE TABLE notes (tenant_id uuid NOT NULL, body text NOT NULL)",
  "ALTER TABLE notes ENABLE ROW LEVEL SECURITY",
  "ALTER TABLE notes FORCE ROW LEVEL SECURITY",
  `CREATE POLICY tenant ON notes USING (${POLICY}) WITH CHECK (${POLICY})`,
  "GRANT SELECT, INSERT, UPDATE, DELETE ON notes TO lugsail_app",
];

beforeAll(async () => {
  database = await createPostgres();
  await withConnection(database.owner, (sql) =>
    Effect.forEach(NOTES, (statement) => sql.unsafe(statement), { discard: true }),
  );
  // The superuser skips the policy, so it can add rows for both tenants.
  await withConnection(
    database.superuser,
    (sql) => sql`INSERT INTO notes VALUES (${A}, 'a1'), (${A}, 'a2'), (${B}, 'b1')`,
  );
});

afterAll(async () => {
  await database.dispose();
});

// One request: its own client, through the pooler, as the app role.
const request = <T, E>(
  program: Effect.Effect<T, E, SqlClient>,
): Promise<Exit.Exit<T, E | SqlError>> =>
  Effect.runPromiseExit(Effect.provide(program, postgresClient(database.app)));

const decodeBodies = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ body: Schema.String })));

// No WHERE on purpose: only the database keeps the tenants apart.
const allBodies = SqlClient.use((sql) =>
  Effect.map(sql`SELECT body FROM notes ORDER BY body`, (rows) =>
    decodeBodies(rows).map(({ body }) => body),
  ),
);

const as = <T, E>(tenantId: TenantId, program: Effect.Effect<T, E, SqlClient>) =>
  inTenant({ tenantId, userId: ANA }, program);

describe("tenant isolation, as the app role", () => {
  it("shows no rows when no tenant is set", async () => {
    expect(await request(allBodies)).toEqual(Exit.succeed([]));
  });

  it("shows only the rows of the tenant, with no WHERE in the query", async () => {
    expect(await request(as(A, allBodies))).toEqual(Exit.succeed(["a1", "a2"]));
    expect(await request(as(B, allBodies))).toEqual(Exit.succeed(["b1"]));
  });

  it("tells the database which user asks, and only inside the scope", async () => {
    const currentUser = SqlClient.use(
      (sql) => sql`SELECT coalesce(current_setting('app.user_id', true), '') AS body`,
    );

    expect(await request(as(A, currentUser))).toEqual(Exit.succeed([{ body: ANA }]));
    expect(await request(Effect.andThen(as(A, Effect.void), currentUser))).toEqual(
      Exit.succeed([{ body: "" }]),
    );
  });

  it("takes a tenant and a user that cannot be swapped", () => {
    expectTypeOf<TenantScope>().toEqualTypeOf<{
      readonly tenantId: TenantId;
      readonly userId: UserId;
      readonly agentClientId: ClientId | null;
    }>();
  });

  it("refuses to write a row of another tenant", async () => {
    const forged = await request(
      withSettings(
        { tenantId: A, userId: ANA },
        SqlClient.use((sql) => sql`INSERT INTO notes VALUES (${B}, 'forged')`),
      ),
    );

    expect(JSON.stringify(forged)).toContain("AuthorizationError");
    expect(await request(as(B, allBodies))).toEqual(Exit.succeed(["b1"]));
  });

  it("keeps nothing of a transaction that fails", async () => {
    const program = inNewTenant(
      { tenantId: A, userId: ANA },
      SqlClient.use((sql) =>
        Effect.andThen(sql`INSERT INTO notes VALUES (${A}, 'half')`, Effect.fail("stop")),
      ),
    );

    expect(await request(program)).toEqual(Exit.fail("stop"));
    expect(await request(as(A, allBodies))).toEqual(Exit.succeed(["a1", "a2"]));
  });

  it("refuses a write that does not go through the wrapper for writes", async () => {
    const write = SqlClient.use((sql) => sql`INSERT INTO notes VALUES (${A}, 'unchecked')`);

    // 25006 is read_only_sql_transaction.
    expect(JSON.stringify(await request(as(A, write)))).toContain('"code":"25006"');
    expect(JSON.stringify(await request(asUser(ANA, write)))).toContain('"code":"25006"');
  });

  it("cannot change the schema", async () => {
    const created = await request(SqlClient.use((sql) => sql`CREATE TABLE mine (n int)`));

    expect(JSON.stringify(created)).toContain("AuthorizationError");
  });
});

describe("a tenant scope inside an open transaction", () => {
  const REFUSED = "A tenant scope cannot run inside a transaction";

  it.each([
    [
      "another tenant",
      (inner: Effect.Effect<ReadonlyArray<string>, SqlError, SqlClient>) => as(A, inner),
    ],
    [
      "a plain transaction",
      (inner: Effect.Effect<ReadonlyArray<string>, SqlError, SqlClient>) =>
        SqlClient.use((sql) => sql.withTransaction(inner)),
    ],
  ])("is refused inside %s, before it reads a row", async (_name, open) => {
    let read = false;

    const inner = as(
      B,
      Effect.tap(allBodies, () => Effect.sync(() => void (read = true))),
    );

    const exit = await request(open(inner));

    expect(Exit.isFailure(exit) && String(Cause.squash(exit.cause))).toContain(REFUSED);
    expect(read).toBe(false);
  });

  it("leaves the outer scope as it was when the refusal is caught", async () => {
    const caught = Effect.catchDefect(as(B, Effect.void), () => Effect.void);
    const forged = SqlClient.use((sql) => sql`INSERT INTO notes VALUES (${B}, 'forged')`);

    expect(await request(as(A, Effect.andThen(caught, allBodies)))).toEqual(
      Exit.succeed(["a1", "a2"]),
    );
    expect(
      JSON.stringify(
        await request(withSettings({ tenantId: A, userId: ANA }, Effect.andThen(caught, forged))),
      ),
    ).toContain("AuthorizationError");
    expect(
      await request(SqlClient.use((sql) => sql.withTransaction(Effect.andThen(caught, allBodies)))),
    ).toEqual(Exit.succeed([]));
  });
});

describe("200 requests at once through a transaction-mode pooler", () => {
  it("never show another tenant's rows, or any rows without a tenant", async () => {
    const kinds = [
      { program: as(A, allBodies), expected: Exit.succeed(["a1", "a2"]) },
      { program: as(B, allBodies), expected: Exit.succeed(["b1"]) },
      { program: allBodies, expected: Exit.succeed([]) },
      {
        program: as(A, Effect.andThen(allBodies, Effect.fail("rolled back"))),
        expected: Exit.fail("rolled back"),
      },
    ];

    const wrong = await Promise.all(
      Array.from({ length: 50 }, () => kinds)
        .flat()
        .map(async ({ program, expected }) => {
          const actual = await request<ReadonlyArray<string>, SqlError | string>(program);

          return JSON.stringify(actual) === JSON.stringify(expected) ? null : actual;
        }),
    );

    expect(wrong).toHaveLength(200);
    expect(wrong.filter((exit) => exit !== null)).toEqual([]);
  });
});

it("keeps tenants apart when they take turns on the one connection of a pool", async () => {
  // Not through the pooler, which would hide a setting that stays.
  const url = new URL(database.app);

  url.port = new URL(database.owner).port;

  const seen = await Effect.runPromise(
    Effect.forEach([as(A, allBodies), allBodies, as(B, allBodies), allBodies], (turn) => turn).pipe(
      Effect.provide(postgresClient(url.href)),
    ),
  );

  expect(seen).toEqual([["a1", "a2"], [], ["b1"], []]);
});

const limit = (sql: SqlClient) => sql`SELECT current_setting('statement_timeout') AS body`;

describe("time limits", () => {
  it("cover each transaction, and do not stay on the shared connection", async () => {
    const inside = await request(SqlClient.use((sql) => oneStep(sql, [limit(sql)])));
    const inTransaction = await request(as(A, SqlClient.use(limit)));
    const after = await request(SqlClient.use(limit));

    expect([inside, inTransaction, after]).toEqual([
      Exit.succeed([[{ body: "5s" }]]),
      Exit.succeed([{ body: "5s" }]),
      Exit.succeed([{ body: "0" }]),
    ]);
  });
});
