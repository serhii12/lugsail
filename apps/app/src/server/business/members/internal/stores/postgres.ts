import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { TenantScope, UserId } from "../../../../foundation/ids.ts";
import { asUser, inTenant } from "../../../../foundation/postgres.ts";
import { Refused } from "../../../action/action.ts";
import { Member, MemberStore, Role } from "../../members.ts";
import { LEAVE, type Removal, REMOVE_MEMBER, REMOVE_OWNER, whyNotAdded } from "../policy.ts";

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
      isActorHere: Schema.Boolean,
    }),
  ]),
);

const ADDED = "member.added";

const roleIn = (sql: SqlClient, { tenantId }: TenantScope, userId: UserId) =>
  sql`(SELECT role FROM members WHERE tenant_id = ${tenantId} AND user_id = ${userId})`;

const addMember = (sql: SqlClient) =>
  Effect.fnUntraced(function* (by: TenantScope, member: Member, key: string | null) {
    const details = JSON.stringify(member);

    // False when it wrote nothing, and then the transaction is undone.
    const isAdded = yield* inTenant(
      by,
      Effect.gen(function* () {
        const added = yield* sql`INSERT INTO members (tenant_id, user_id, role)
          SELECT ${by.tenantId}::uuid, ${member.userId}, ${member.role}
          WHERE ${roleIn(sql, by, by.userId)} IS NOT NULL
          ON CONFLICT DO NOTHING RETURNING role`;

        if (added.length === 0) {
          return yield* Effect.fail("nothing-written" as const);
        }

        const events = yield* sql`INSERT INTO audit_events
            (tenant_id, actor_id, name, details, request_key)
          VALUES (${by.tenantId}, ${by.userId}, ${ADDED}, ${details}::text::jsonb, ${key})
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
            coalesce(bool_or(tenant_id = ${by.tenantId} AND name = ${ADDED}
              AND details = ${details}::text::jsonb), false) AS "isSame",
            count(*) > 0 AS "isKeyUsed",
            ${roleIn(sql, by, by.userId)} IS NOT NULL AS "isActorHere"
          FROM audit_events WHERE actor_id = ${by.userId} AND request_key = ${key}`,
    ).pipe(Effect.flatMap(decodeAttempt));

    const code = whyNotAdded(attempt);

    return code === null ? undefined : yield* Effect.fail(new Refused(code));
  });

const takeOut =
  (sql: SqlClient) =>
  <Code extends string>(by: TenantScope, userId: UserId, { event, whyNot }: Removal<Code>) =>
    inTenant(
      by,
      Effect.gen(function* () {
        // First and on its own, so the next statement sees what others did until now.
        yield* sql`SELECT 1 FROM tenants WHERE id = ${by.tenantId} FOR NO KEY UPDATE`;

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

        return yield* sql`INSERT INTO audit_events (tenant_id, actor_id, name, details)
          VALUES (${by.tenantId}, ${by.userId}, ${event},
                  ${JSON.stringify({ userId, role: standing.role })}::text::jsonb)`;
      }),
    ).pipe(Effect.asVoid);

export const postgresMemberStore: Layer.Layer<MemberStore, never, SqlClient> = Layer.effect(
  MemberStore,
)(
  Effect.map(SqlClient, (sql) => {
    const add = addMember(sql);
    const remove = takeOut(sql);

    const write = <A, Code extends string>(
      name: string,
      step: Effect.Effect<A, Refused<Code> | SqlError | Schema.SchemaError, SqlClient>,
    ): Effect.Effect<A, Refused<Code>> =>
      step.pipe(
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
        Effect.provideService(SqlClient, sql),
        Effect.withSpan(`postgres.members.${name}`),
      );

    const read = <A>(
      name: string,
      step: Effect.Effect<A, SqlError | Schema.SchemaError, SqlClient>,
    ): Effect.Effect<A> => Effect.orDie(write(name, step));

    return {
      roleOf: (userId, tenantId) =>
        read(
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
        read(
          "list",
          inTenant(
            by,
            sql`SELECT user_id AS "userId", role FROM members
                WHERE tenant_id = ${by.tenantId} AND user_id > ${after ?? ""}
                ORDER BY user_id LIMIT ${limit}`,
          ).pipe(Effect.flatMap(decodeMembers)),
        ),

      add: (by, member, key) => write("add", add(by, member, key)),
      remove: (by, userId) => write("remove", remove(by, userId, REMOVE_MEMBER)),
      removeOwner: (by, userId) => write("removeOwner", remove(by, userId, REMOVE_OWNER)),
      leave: (by) => write("leave", remove(by, by.userId, LEAVE)),
    };
  }),
);
