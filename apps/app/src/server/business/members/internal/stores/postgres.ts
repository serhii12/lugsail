import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { TenantScope, UserId } from "../../../../foundation/ids.ts";
import { asUser, inTenant, writeInTenant } from "../../../../foundation/postgres.ts";
import { Refused } from "../../../action/action.ts";
import { Member, MemberStore, Role } from "../../members.ts";
import {
  LEAVE,
  type Removal,
  REMOVE_MEMBER,
  REMOVE_OWNER,
  ruleToAdd,
  whyNotAdded,
} from "../policy.ts";

const decodeMembers = Schema.decodeUnknownEffect(Schema.Array(Member));

const decodeStanding = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      actor: Schema.NullOr(Role),
      role: Schema.NullOr(Role),
      isPersonal: Schema.Boolean,
      hasOtherOwner: Schema.Boolean,
    }),
  ]),
);

const decodeAttempt = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      isSame: Schema.Boolean,
      isKeyUsed: Schema.Boolean,
      actor: Schema.NullOr(Role),
    }),
  ]),
);

const roleIn = (sql: SqlClient, { tenantId }: TenantScope, userId: UserId) =>
  sql`(SELECT role FROM members WHERE tenant_id = ${tenantId} AND user_id = ${userId})`;

const addMember = (sql: SqlClient) =>
  Effect.fnUntraced(function* (by: TenantScope, member: Member, key: string) {
    const details = JSON.stringify(member);
    const rule = ruleToAdd(member.role);

    // False when it wrote nothing, and then the transaction is undone. Also for someone who may not
    // add, because an earlier run of the same request may have added this person.
    const isAdded = yield* writeInTenant(
      by,
      { allowed: rule.allowed, refuse: () => "nothing-written" as const },
      Effect.gen(function* () {
        const added = yield* sql`INSERT INTO members (tenant_id, user_id, role)
          VALUES (${by.tenantId}, ${member.userId}, ${member.role})
          ON CONFLICT DO NOTHING RETURNING role`;

        if (added.length === 0) {
          return yield* Effect.fail("nothing-written" as const);
        }

        const events = yield* sql`INSERT INTO audit_events
            (tenant_id, user_id, name, details, request_key, agent_client_id)
          VALUES (${by.tenantId}, ${by.userId}, ${rule.records}, ${details}::text::jsonb, ${key},
                  ${by.agentClientId})
          ON CONFLICT DO NOTHING RETURNING id`;

        return events.length === 1 || (yield* Effect.fail("nothing-written" as const));
      }),
    ).pipe(
      Effect.catchIf(
        (error) => error === "nothing-written",
        () => Effect.succeed(false),
      ),
    );

    if (isAdded) {
      return undefined;
    }

    // As the user, because the key may belong to another tenant.
    const [attempt] = yield* asUser(
      by.userId,
      sql`SELECT
            coalesce(bool_or(tenant_id = ${by.tenantId} AND name = ${rule.records}
              AND details = ${details}::text::jsonb), false) AS "isSame",
            count(*) > 0 AS "isKeyUsed",
            ${roleIn(sql, by, by.userId)} AS actor
          FROM audit_events WHERE user_id = ${by.userId} AND request_key = ${key}`,
    ).pipe(Effect.flatMap(decodeAttempt));

    const code = whyNotAdded(rule, attempt);

    return code === null ? undefined : yield* Effect.fail(new Refused(code));
  });

const takeOut =
  (sql: SqlClient) =>
  <Code extends string>(by: TenantScope, userId: UserId, { rule, whyNot }: Removal<Code>) =>
    writeInTenant(
      by,
      { allowed: rule.allowed, refuse: (code) => new Refused(code) },
      Effect.gen(function* () {
        const [standing] = yield* sql`SELECT
            ${roleIn(sql, by, by.userId)} AS actor,
            ${roleIn(sql, by, userId)} AS role,
            personal_of IS NOT DISTINCT FROM ${userId} AS "isPersonal",
            EXISTS (SELECT 1 FROM members WHERE tenant_id = ${by.tenantId}
              AND role = 'owner' AND user_id <> ${userId}) AS "hasOtherOwner"
          FROM tenants WHERE id = ${by.tenantId}`.pipe(
          Effect.flatMap((rows) => Effect.orDie(decodeStanding(rows))),
        );

        const code = whyNot(standing);

        if (code !== null) {
          return yield* Effect.fail(new Refused(code));
        }

        yield* sql`DELETE FROM members WHERE tenant_id = ${by.tenantId} AND user_id = ${userId}`;

        return yield* sql`INSERT INTO audit_events
            (tenant_id, user_id, name, details, agent_client_id)
          VALUES (${by.tenantId}, ${by.userId}, ${rule.records},
                  ${JSON.stringify({ userId, role: standing.role })}::text::jsonb,
                  ${by.agentClientId})`;
      }),
    ).pipe(Effect.asVoid);

export const postgresMemberStore: Layer.Layer<MemberStore, never, SqlClient> = Layer.effect(
  MemberStore,
)(
  Effect.map(SqlClient, (sql) => {
    const add = addMember(sql);
    const remove = takeOut(sql);

    const mayRefuse = <A, Code extends string>(
      name: string,
      step: Effect.Effect<A, Refused<Code> | SqlError | Schema.SchemaError, SqlClient>,
    ): Effect.Effect<A, Refused<Code>> =>
      step.pipe(
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
        Effect.provideService(SqlClient, sql),
        Effect.withSpan(`postgres.members.${name}`),
      );

    const neverRefuses = <A>(
      name: string,
      step: Effect.Effect<A, SqlError | Schema.SchemaError, SqlClient>,
    ): Effect.Effect<A> => Effect.orDie(mayRefuse(name, step));

    return {
      roleOf: (userId, tenantId) =>
        neverRefuses(
          "roleOf",
          inTenant(
            { tenantId, userId },
            sql`SELECT user_id AS "userId", role FROM members
                WHERE tenant_id = ${tenantId} AND user_id = ${userId}`,
          ).pipe(
            Effect.flatMap(decodeMembers),
            Effect.map(([member]) => member?.role ?? null),
          ),
        ),

      list: (by, { after, limit }) =>
        neverRefuses(
          "list",
          inTenant(
            by,
            sql`SELECT user_id AS "userId", role FROM members
                WHERE tenant_id = ${by.tenantId} AND user_id > ${after ?? ""}
                ORDER BY user_id LIMIT ${limit}`,
          ).pipe(Effect.flatMap(decodeMembers)),
        ),

      add: (by, member, key) => mayRefuse("add", add(by, member, key)),
      remove: (by, userId) => mayRefuse("remove", remove(by, userId, REMOVE_MEMBER)),
      removeOwner: (by, userId) => mayRefuse("removeOwner", remove(by, userId, REMOVE_OWNER)),
      leave: (by) => mayRefuse("leave", remove(by, by.userId, LEAVE)),
    };
  }),
);
