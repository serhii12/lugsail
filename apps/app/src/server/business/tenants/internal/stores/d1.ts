import { Effect, Layer, Schema } from "effect";

import { TenantId, type TenantScope } from "../../../../foundation/ids.ts";
import { Refused } from "../../../action/action.ts";
import { actions, Tenant, TenantStore, type TenantStoreContract } from "../../tenants.ts";
import { whyNotRenamed } from "../policy.ts";

const Row = Schema.Struct({ ...Tenant.fields, personal: Schema.Literals([0, 1]) });

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const toTenants = (result: Pick<D1Result, "results"> | undefined) =>
  decodeRows(result?.results ?? []).pipe(
    Effect.map((found) => found.map((row) => ({ ...row, personal: row.personal === 1 }))),
    Effect.orDie,
  );

const CREATED = actions.createTenant.records;

// What the user in ?1 sees. Each query adds which tenants.
const TENANTS_OF = `SELECT t.id, t.name, t.version, t.personal_of IS ?1 AS personal, m.role
  FROM members m JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = ?1`;

const createTenant =
  (db: D1Database): TenantStoreContract["create"] =>
  (userId, name, key, agentClientId) =>
    Effect.suspend(() => {
      const id = crypto.randomUUID();
      const details = JSON.stringify({ name });

      return Effect.promise(() =>
        db.batch([
          db
            .prepare(
              `INSERT INTO tenants (id, name) SELECT ?1, ?2 WHERE NOT EXISTS (
                 SELECT 1 FROM audit_events WHERE user_id = ?3 AND request_key = ?4)`,
            )
            .bind(id, name, userId, key),
          db
            .prepare(
              `INSERT INTO members (tenant_id, user_id, role) SELECT ?1, ?2, 'owner'
               WHERE changes() = 1`,
            )
            .bind(id, userId),
          db
            .prepare(
              `INSERT INTO audit_events (tenant_id, user_id, name, details, request_key,
                 agent_client_id)
               SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE changes() = 1`,
            )
            .bind(id, userId, CREATED, details, key, agentClientId),
          // Finds the tenant of the first run with this key, which may be this one.
          db
            .prepare(
              `${TENANTS_OF} AND (t.id = ?5 OR t.id = (
                 SELECT tenant_id FROM audit_events
                 WHERE user_id = ?1 AND request_key = ?2 AND name = ?3 AND details = ?4))`,
            )
            .bind(userId, key, CREATED, details, id),
        ]),
      );
    }).pipe(
      Effect.flatMap((results) => toTenants(results[3])),
      Effect.flatMap(([tenant]) =>
        tenant === undefined
          ? Effect.fail(new Refused("idempotency-key-reused"))
          : Effect.succeed(tenant),
      ),
      Effect.withSpan("d1.tenants.create"),
    );

const openPersonal =
  (db: D1Database): TenantStoreContract["openPersonal"] =>
  (userId, agentClientId) =>
    Effect.suspend(() => {
      const id = TenantId.make(crypto.randomUUID());

      return Effect.promise(() =>
        db.batch([
          db
            .prepare("INSERT INTO tenants (id, personal_of) VALUES (?1, ?2) ON CONFLICT DO NOTHING")
            .bind(id, userId),
          db
            .prepare(
              `INSERT INTO members (tenant_id, user_id, role) SELECT ?1, ?2, 'owner'
               WHERE changes() = 1`,
            )
            .bind(id, userId),
          db
            .prepare(
              `INSERT INTO audit_events (tenant_id, user_id, name, details, agent_client_id)
               SELECT ?1, ?2, ?3, ?4, ?5 WHERE changes() = 1`,
            )
            .bind(id, userId, CREATED, JSON.stringify({ name: null }), agentClientId),
        ]),
      );
    }).pipe(Effect.asVoid, Effect.withSpan("d1.tenants.openPersonal"));

const renameTenant = (db: D1Database) =>
  Effect.fn("d1.tenants.rename")(function* (by: TenantScope, name: string, version: number) {
    const [updated, , found] = yield* Effect.promise(() =>
      db.batch([
        db
          .prepare(
            `UPDATE tenants SET name = ?3, version = version + 1
             WHERE id = ?1 AND version = ?4
               AND EXISTS (SELECT 1 FROM members WHERE tenant_id = ?1 AND user_id = ?2
                 AND role IN (SELECT value FROM json_each(?5)))`,
          )
          .bind(
            by.tenantId,
            by.userId,
            name,
            version,
            JSON.stringify(actions.renameTenant.allowed),
          ),
        db
          .prepare(
            `INSERT INTO audit_events (tenant_id, user_id, name, details, agent_client_id)
             SELECT ?1, ?2, ?3, ?4, ?5 WHERE changes() = 1`,
          )
          .bind(
            by.tenantId,
            by.userId,
            actions.renameTenant.records,
            JSON.stringify({ name }),
            by.agentClientId,
          ),
        db.prepare(`${TENANTS_OF} AND t.id = ?2`).bind(by.userId, by.tenantId),
      ]),
    );

    // As it is after the update.
    const [tenant] = yield* toTenants(found);

    if (tenant !== undefined && updated?.meta.changes === 1) {
      return tenant;
    }

    return yield* Effect.fail(new Refused(whyNotRenamed(tenant, version) ?? "version-conflict"));
  });

export const d1TenantStore = (db: D1Database): Layer.Layer<TenantStore> =>
  Layer.succeed(TenantStore)({
    list: (userId, { after, limit }) =>
      Effect.promise(() =>
        db
          .prepare(`${TENANTS_OF} AND m.tenant_id > ?2 ORDER BY m.tenant_id LIMIT ?3`)
          .bind(userId, after ?? "", limit)
          .all(),
      ).pipe(Effect.flatMap(toTenants), Effect.withSpan("d1.tenants.list")),

    create: createTenant(db),
    openPersonal: openPersonal(db),

    read: (by) =>
      Effect.promise(() =>
        db.prepare(`${TENANTS_OF} AND t.id = ?2`).bind(by.userId, by.tenantId).all(),
      ).pipe(
        Effect.flatMap(toTenants),
        Effect.flatMap(([tenant]) =>
          tenant === undefined ? Effect.fail(new Refused("not-found")) : Effect.succeed(tenant),
        ),
        Effect.withSpan("d1.tenants.read"),
      ),

    rename: renameTenant(db),
  });
