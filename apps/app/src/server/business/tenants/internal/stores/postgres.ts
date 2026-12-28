import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  type ClientId,
  TenantId,
  type TenantScope,
  type UserId,
} from "../../../../foundation/ids.ts";
import { asUser, inTenant, inNewTenant, writeInTenant } from "../../../../foundation/postgres.ts";
import { Refused } from "../../../action/action.ts";
import { actions, Tenant, TenantStore } from "../../tenants.ts";
import { whyNotRenamed } from "../policy.ts";

const decodeTenants = Schema.decodeUnknownEffect(Schema.Array(Tenant));

const CREATED = actions.createTenant.records;

// What this user sees. Each query adds which tenants.
const tenantsOf = (sql: SqlClient, userId: UserId) =>
  sql`SELECT t.id, t.name, t.version, t.personal_of IS NOT DISTINCT FROM ${userId} AS personal,
             m.role
      FROM members m JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = ${userId}`;

interface New {
  readonly userId: UserId;
  readonly name: string | null;
  readonly key: string | null;
  readonly agentClientId: ClientId | null;
}

// True when it was made. False when the key or the personal workspace exists, and then the
// transaction is undone.
const insertTenant = (sql: SqlClient, id: TenantId, { userId, name, key, agentClientId }: New) =>
  inNewTenant(
    { tenantId: id, userId },
    Effect.gen(function* () {
      const made = yield* sql`INSERT INTO tenants (id, name, personal_of)
        VALUES (${id}, ${name}, ${name === null ? userId : null})
        ON CONFLICT DO NOTHING RETURNING id`;

      if (made.length === 0) {
        return yield* Effect.fail("nothing-written" as const);
      }

      yield* sql`INSERT INTO members (tenant_id, user_id, role) VALUES (${id}, ${userId}, 'owner')`;

      const events = yield* sql`INSERT INTO audit_events
          (tenant_id, user_id, name, details, request_key, agent_client_id)
        VALUES (${id}, ${userId}, ${CREATED}, ${JSON.stringify({ name })}::text::jsonb, ${key},
                ${agentClientId})
        ON CONFLICT DO NOTHING RETURNING id`;

      return events.length === 1 || (yield* Effect.fail("nothing-written" as const));
    }),
  ).pipe(
    Effect.catchIf(
      (error) => error === "nothing-written",
      () => Effect.succeed(false),
    ),
  );

const createTenant = (sql: SqlClient) =>
  Effect.fnUntraced(function* (made: New & { readonly name: string }) {
    const { userId, name, key } = made;
    const id = TenantId.make(crypto.randomUUID());

    if (yield* insertTenant(sql, id, made)) {
      return { id, name, version: 1, personal: false, role: "owner" } as const;
    }

    const [earlier] = yield* asUser(
      userId,
      sql`${tenantsOf(sql, userId)} AND t.id = (
            SELECT tenant_id FROM audit_events
            WHERE user_id = ${userId} AND request_key = ${key} AND name = ${CREATED}
              AND details = ${JSON.stringify({ name })}::text::jsonb)`,
    ).pipe(Effect.flatMap(decodeTenants));

    return earlier ?? (yield* Effect.fail(new Refused("idempotency-key-reused")));
  });

const renameTenant = (sql: SqlClient) =>
  Effect.fnUntraced(function* (by: TenantScope, name: string, version: number) {
    return yield* writeInTenant(
      by,
      { allowed: actions.renameTenant.allowed, refuse: (code) => new Refused(code) },
      Effect.gen(function* () {
        const [found] = yield* sql`${tenantsOf(sql, by.userId)} AND t.id = ${by.tenantId}`.pipe(
          Effect.flatMap(decodeTenants),
        );

        const code = whyNotRenamed(found, version);

        if (found === undefined || code !== null) {
          return yield* Effect.fail(new Refused(code ?? "not-found"));
        }

        yield* sql`UPDATE tenants SET name = ${name}, version = version + 1
          WHERE id = ${by.tenantId}`;

        yield* sql`INSERT INTO audit_events
            (tenant_id, user_id, name, details, agent_client_id)
          VALUES (${by.tenantId}, ${by.userId}, ${actions.renameTenant.records},
                  ${JSON.stringify({ name })}::text::jsonb, ${by.agentClientId})`;

        return { ...found, name, version: version + 1 };
      }),
    );
  });

export const postgresTenantStore: Layer.Layer<TenantStore, never, SqlClient> = Layer.effect(
  TenantStore,
)(
  Effect.map(SqlClient, (sql) => {
    const create = createTenant(sql);
    const rename = renameTenant(sql);

    const mayRefuse = <A, Code extends string>(
      name: string,
      step: Effect.Effect<A, Refused<Code> | SqlError | Schema.SchemaError, SqlClient>,
    ): Effect.Effect<A, Refused<Code>> =>
      step.pipe(
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
        Effect.provideService(SqlClient, sql),
        Effect.withSpan(`postgres.tenants.${name}`),
      );

    const neverRefuses = <A>(
      name: string,
      step: Effect.Effect<A, SqlError | Schema.SchemaError, SqlClient>,
    ): Effect.Effect<A> => Effect.orDie(mayRefuse(name, step));

    return {
      list: (userId, { after, limit }) =>
        neverRefuses(
          "list",
          asUser(
            userId,
            sql`${tenantsOf(sql, userId)}
                AND (${after}::uuid IS NULL OR m.tenant_id > ${after}::uuid)
                ORDER BY m.tenant_id LIMIT ${limit}`,
          ).pipe(Effect.flatMap(decodeTenants)),
        ),

      create: (userId, name, key, agentClientId) =>
        mayRefuse("create", create({ userId, name, key, agentClientId })),

      openPersonal: (userId, agentClientId) =>
        neverRefuses(
          "openPersonal",
          Effect.suspend(() =>
            insertTenant(sql, TenantId.make(crypto.randomUUID()), {
              userId,
              name: null,
              key: null,
              agentClientId,
            }),
          ).pipe(Effect.asVoid),
        ),

      read: (by) =>
        mayRefuse(
          "read",
          inTenant(by, sql`${tenantsOf(sql, by.userId)} AND t.id = ${by.tenantId}`).pipe(
            Effect.flatMap(decodeTenants),
            Effect.flatMap(([tenant]) =>
              tenant === undefined ? Effect.fail(new Refused("not-found")) : Effect.succeed(tenant),
            ),
          ),
        ),

      rename: (by, name, version) => mayRefuse("rename", rename(by, name, version)),
    };
  }),
);
