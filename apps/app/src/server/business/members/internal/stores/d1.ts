import { Effect, Layer, Schema } from "effect";

import type { TenantScope, UserId } from "../../../../foundation/ids.ts";
import { Refused } from "../../../action/action.ts";
import { Member, MemberStore, type MemberStoreContract, Role } from "../../members.ts";
import {
  LEAVE,
  type Removal,
  REMOVE_MEMBER,
  REMOVE_OWNER,
  ruleToAdd,
  whyNotAdded,
} from "../policy.ts";

const decodeMembers = Schema.decodeUnknownEffect(Schema.Array(Member));

const Flag = Schema.Literals([0, 1]);

const decodeStanding = Schema.decodeUnknownEffect(
  Schema.Struct({
    actor: Schema.NullOr(Role),
    role: Schema.NullOr(Role),
    isPersonal: Flag,
    hasOtherOwner: Flag,
  }),
);

const decodeAttempt = Schema.decodeUnknownEffect(
  Schema.Struct({ isSame: Flag, isKeyUsed: Flag, actor: Schema.NullOr(Role) }),
);

const addMember =
  (db: D1Database): MemberStoreContract["add"] =>
  (by, member, key) => {
    const details = JSON.stringify(member);
    const rule = ruleToAdd(member.role);

    return Effect.promise(() =>
      db.batch([
        db
          .prepare(
            `INSERT INTO members (tenant_id, user_id, role) SELECT ?1, ?2, ?3
             WHERE EXISTS (SELECT 1 FROM members WHERE tenant_id = ?1 AND user_id = ?4
                 AND role IN (SELECT value FROM json_each(?6)))
               AND NOT EXISTS (SELECT 1 FROM audit_events WHERE user_id = ?4 AND request_key = ?5)
             ON CONFLICT DO NOTHING`,
          )
          .bind(
            by.tenantId,
            member.userId,
            member.role,
            by.userId,
            key,
            JSON.stringify(rule.allowed),
          ),
        db
          .prepare(
            `INSERT INTO audit_events (tenant_id, user_id, name, details, request_key,
               agent_client_id)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE changes() = 1`,
          )
          .bind(by.tenantId, by.userId, rule.records, details, key, by.agentClientId),
        db
          .prepare(
            `SELECT
               EXISTS (SELECT 1 FROM audit_events WHERE tenant_id = ?1 AND user_id = ?2
                 AND name = ?3 AND details = ?4 AND request_key = ?5) AS isSame,
               EXISTS (SELECT 1 FROM audit_events
                 WHERE user_id = ?2 AND request_key = ?5) AS isKeyUsed,
               (SELECT role FROM members WHERE tenant_id = ?1 AND user_id = ?2) AS actor`,
          )
          .bind(by.tenantId, by.userId, rule.records, details, key),
      ]),
    ).pipe(
      Effect.flatMap(([added, , attempt]) =>
        added?.meta.changes === 1
          ? Effect.succeed(null)
          : Effect.map(Effect.orDie(decodeAttempt(attempt?.results[0])), (found) =>
              whyNotAdded(rule, {
                isSame: found.isSame === 1,
                isKeyUsed: found.isKeyUsed === 1,
                actor: found.actor,
              }),
            ),
      ),
      Effect.flatMap((code) => (code === null ? Effect.void : Effect.fail(new Refused(code)))),
      Effect.withSpan("d1.members.add"),
    );
  };

const takeOut =
  (db: D1Database) =>
  <Code extends string>(
    by: TenantScope,
    userId: UserId,
    { rule, takes, whyNot }: Removal<Code>,
  ): Effect.Effect<void, Refused<Code>> =>
    Effect.promise(() =>
      db.batch([
        db
          .prepare(
            `SELECT
               (SELECT role FROM members WHERE tenant_id = ?1 AND user_id = ?2) AS actor,
               (SELECT role FROM members WHERE tenant_id = ?1 AND user_id = ?3) AS role,
               personal_of IS ?3 AS isPersonal,
               EXISTS (SELECT 1 FROM members WHERE tenant_id = ?1
                 AND role = 'owner' AND user_id <> ?3) AS hasOtherOwner
             FROM tenants WHERE id = ?1`,
          )
          .bind(by.tenantId, by.userId, userId),
        // The event first, because it takes the role from the row that goes. The next statement
        // deletes that row only if the event was written.
        db
          .prepare(
            `INSERT INTO audit_events (tenant_id, user_id, name, details, agent_client_id)
             SELECT tenant_id, ?2, ?4, json_object('userId', user_id, 'role', role), ?7 FROM members
             WHERE tenant_id = ?1 AND user_id = ?3
               AND role IN (SELECT value FROM json_each(?5))
               AND EXISTS (SELECT 1 FROM members WHERE tenant_id = ?1 AND user_id = ?2
                 AND role IN (SELECT value FROM json_each(?6)))
               AND NOT EXISTS (SELECT 1 FROM tenants WHERE id = ?1 AND personal_of = ?3)
               AND (role <> 'owner' OR EXISTS (SELECT 1 FROM members WHERE tenant_id = ?1
                 AND role = 'owner' AND user_id <> ?3))`,
          )
          .bind(
            by.tenantId,
            by.userId,
            userId,
            rule.records,
            JSON.stringify(takes),
            JSON.stringify(rule.allowed),
            by.agentClientId,
          ),
        db
          .prepare("DELETE FROM members WHERE tenant_id = ?1 AND user_id = ?2 AND changes() = 1")
          .bind(by.tenantId, userId),
      ]),
    ).pipe(
      Effect.flatMap((results) => Effect.orDie(decodeStanding(results[0]?.results[0]))),
      Effect.map((found) =>
        whyNot({
          ...found,
          isPersonal: found.isPersonal === 1,
          hasOtherOwner: found.hasOtherOwner === 1,
        }),
      ),
      Effect.flatMap((code) => (code === null ? Effect.void : Effect.fail(new Refused(code)))),
      Effect.withSpan("d1.members.remove"),
    );

export const d1MemberStore = (db: D1Database): Layer.Layer<MemberStore> => {
  const remove = takeOut(db);

  return Layer.succeed(MemberStore)({
    roleOf: (userId, tenantId) =>
      Effect.promise(() =>
        db
          .prepare(
            "SELECT user_id AS userId, role FROM members WHERE tenant_id = ?1 AND user_id = ?2",
          )
          .bind(tenantId, userId)
          .all(),
      ).pipe(
        Effect.flatMap(({ results }) => decodeMembers(results)),
        Effect.map(([member]) => member?.role ?? null),
        Effect.orDie,
        Effect.withSpan("d1.members.roleOf"),
      ),

    list: (by, { after, limit }) =>
      Effect.promise(() =>
        db
          .prepare(
            `SELECT user_id AS userId, role FROM members
             WHERE tenant_id = ?1 AND user_id > ?2 ORDER BY user_id LIMIT ?3`,
          )
          .bind(by.tenantId, after ?? "", limit)
          .all(),
      ).pipe(
        Effect.flatMap(({ results }) => decodeMembers(results)),
        Effect.orDie,
        Effect.withSpan("d1.members.list"),
      ),

    add: addMember(db),
    remove: (by, userId) => remove(by, userId, REMOVE_MEMBER),
    removeOwner: (by, userId) => remove(by, userId, REMOVE_OWNER),
    leave: (by) => remove(by, by.userId, LEAVE),
  });
};
