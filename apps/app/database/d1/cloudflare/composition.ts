import { Layer } from "effect";

import { authLayer } from "../../../src/server/business/auth/internal/service.ts";
import {
  d1IdentityStore,
  d1SessionOperator,
  d1SessionStore,
} from "../../../src/server/business/auth/internal/stores/d1.ts";
import { d1IdempotencyStore } from "../../../src/server/business/idempotency/internal/stores/d1.ts";
import { d1JobOperator, d1JobStore } from "../../../src/server/business/jobs/internal/stores/d1.ts";
import { d1MemberStore } from "../../../src/server/business/members/internal/stores/d1.ts";
import { d1OrderStore } from "../../../src/server/business/orders/internal/stores/d1.ts";
import { d1TenantStore } from "../../../src/server/business/tenants/internal/stores/d1.ts";
import { type D1OneByOne, d1Probe } from "../../../src/server/foundation/d1.ts";
import type { CloudflareDatabase } from "../../cloudflare.ts";

// What a command of a person needs of the stores, and no more.
export const operatorStores = (db: D1OneByOne) =>
  Layer.merge(d1SessionOperator(db), d1JobOperator(db));

export const liveServices: CloudflareDatabase<D1Database>["liveServices"] = (env) =>
  Layer.mergeAll(
    authLayer.pipe(Layer.provide([d1IdentityStore(env.DB), d1SessionStore(env.DB)])),
    d1IdempotencyStore(env.DB),
    d1JobStore(env.DB),
    d1MemberStore(env.DB),
    d1TenantStore(env.DB),
    d1OrderStore(env.DB),
    d1Probe(env.DB, NEWEST_MIGRATION),
  );
