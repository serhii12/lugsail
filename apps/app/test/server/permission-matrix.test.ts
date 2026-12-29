import { describe, expect, it } from "vite-plus/test";

import { manifestOf } from "../../src/server/app/manifest.ts";
import { app, type Asks, CALLERS, type Door, outcomesOf, RAN } from "../support/permissions.ts";

const NO = "401 unauthenticated";
const ROLE = "403 forbidden";
const ASK = "403 needs-confirmation";
const SCOPE = "403 insufficient-scope";
const BOT = "403 bot-check-failed";
const OUT = "404 not-found";
const KEY = "400 idempotency-key-required";

type Outcome =
  | typeof RAN
  | typeof NO
  | typeof ROLE
  | typeof ASK
  | typeof SCOPE
  | typeof BOT
  | typeof OUT;

type Outcomes = readonly [
  nobody: Outcome,
  sessionOwner: Outcome,
  sessionAdmin: Outcome,
  sessionMember: Outcome,
  sessionOutside: Outcome,
  tokenOwner: Outcome,
  tokenAdmin: Outcome,
  tokenMember: Outcome,
  tokenOutside: Outcome,
  readOwner: Outcome,
  noScopeOwner: Outcome,
];

interface Pinned extends Asks {
  readonly http: Outcomes;
  // The door reads no cookie, so a session is nobody there.
  readonly mcp: Outcomes;
  readonly key: "none" | "optional" | "required";
}

const TENANTS = "/api/v1/tenants";

// Written by hand, and only here. Change a row only when you mean to change who may do it.
const MATRIX = {
  add_member: {
    http: [NO, RAN, RAN, ROLE, OUT, RAN, RAN, ROLE, OUT, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, ROLE, OUT, SCOPE, SCOPE],
    key: "required",
    status: 201,
    request: ({ tenant, ids }) => ({
      method: "POST",
      path: `${TENANTS}/${tenant}/members`,
      json: { userId: ids.outsider, role: "member" },
    }),
    input: ({ tenant, ids }) => ({ tenantId: tenant, userId: ids.outsider, role: "member" }),
  },
  add_owner: {
    http: [NO, RAN, ROLE, ROLE, OUT, ASK, ROLE, ROLE, OUT, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, ASK, ROLE, ROLE, OUT, SCOPE, SCOPE],
    key: "required",
    status: 201,
    request: ({ tenant, ids }) => ({
      method: "POST",
      path: `${TENANTS}/${tenant}/owners`,
      json: { userId: ids.outsider },
    }),
    input: ({ tenant, ids }) => ({ tenantId: tenant, userId: ids.outsider }),
  },
  create_tenant: {
    http: [NO, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, RAN, RAN, SCOPE, SCOPE],
    key: "required",
    status: 201,
    request: () => ({ method: "POST", path: TENANTS, json: { name: "New" } }),
    input: () => ({ name: "New" }),
  },
  leave_tenant: {
    http: [NO, ROLE, RAN, RAN, OUT, ROLE, RAN, RAN, OUT, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, ROLE, RAN, RAN, OUT, SCOPE, SCOPE],
    key: "optional",
    status: 204,
    request: ({ tenant }) => ({ method: "POST", path: `${TENANTS}/${tenant}/leave` }),
    input: ({ tenant }) => ({ tenantId: tenant }),
  },
  list_members: {
    http: [NO, RAN, RAN, RAN, OUT, RAN, RAN, RAN, OUT, RAN, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, RAN, OUT, RAN, SCOPE],
    key: "none",
    status: 200,
    request: ({ tenant }) => ({ path: `${TENANTS}/${tenant}/members` }),
    input: ({ tenant }) => ({ tenantId: tenant }),
  },
  list_tenants: {
    http: [NO, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, RAN, RAN, RAN, SCOPE],
    key: "none",
    status: 200,
    request: () => ({ path: TENANTS }),
    input: () => ({}),
  },
  read_job: {
    http: [RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN],
    mcp: [RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN],
    key: "none",
    status: 200,
    request: ({ job }) => ({ path: `/api/public/jobs?id=${job}` }),
    input: ({ job }) => ({ id: job }),
  },
  read_order: {
    http: [RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN],
    mcp: [RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN],
    key: "none",
    status: 200,
    request: ({ order }) => ({ path: `/api/public/orders?id=${order}` }),
    input: ({ order }) => ({ id: order }),
  },
  read_tenant: {
    http: [NO, RAN, RAN, RAN, OUT, RAN, RAN, RAN, OUT, RAN, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, RAN, OUT, RAN, SCOPE],
    key: "none",
    status: 200,
    request: ({ tenant }) => ({ path: `${TENANTS}/${tenant}` }),
    input: ({ tenant }) => ({ tenantId: tenant }),
  },
  remove_member: {
    http: [NO, RAN, RAN, ROLE, OUT, RAN, RAN, ROLE, OUT, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, ROLE, OUT, SCOPE, SCOPE],
    key: "optional",
    status: 204,
    request: ({ tenant, ids }) => ({
      method: "DELETE",
      path: `${TENANTS}/${tenant}/members/${ids.otherMember}`,
    }),
    input: ({ tenant, ids }) => ({ tenantId: tenant, userId: ids.otherMember }),
  },
  remove_owner: {
    http: [NO, RAN, ROLE, ROLE, OUT, ASK, ROLE, ROLE, OUT, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, ASK, ROLE, ROLE, OUT, SCOPE, SCOPE],
    key: "optional",
    status: 204,
    request: ({ tenant, ids }) => ({
      method: "DELETE",
      path: `${TENANTS}/${tenant}/owners/${ids.otherOwner}`,
    }),
    input: ({ tenant, ids }) => ({ tenantId: tenant, userId: ids.otherOwner }),
  },
  rename_tenant: {
    http: [NO, RAN, RAN, ROLE, OUT, RAN, RAN, ROLE, OUT, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, ROLE, OUT, SCOPE, SCOPE],
    key: "optional",
    status: 200,
    request: ({ tenant }) => ({
      method: "PATCH",
      path: `${TENANTS}/${tenant}`,
      json: { name: "New", version: 1 },
    }),
    input: ({ tenant }) => ({ tenantId: tenant, name: "New", version: 1 }),
  },
  resend_links: {
    http: [BOT, BOT, BOT, BOT, BOT, RAN, RAN, RAN, RAN, RAN, RAN],
    mcp: [BOT, BOT, BOT, BOT, BOT, RAN, RAN, RAN, RAN, RAN, RAN],
    key: "required",
    status: 200,
    request: () => ({
      method: "POST",
      path: "/api/public/orders/links",
      json: { email: "buyer@shop.example" },
    }),
    input: () => ({ email: "buyer@shop.example" }),
  },
  sign_out_everywhere: {
    http: [NO, RAN, RAN, RAN, RAN, RAN, RAN, RAN, RAN, SCOPE, SCOPE],
    mcp: [NO, NO, NO, NO, NO, RAN, RAN, RAN, RAN, SCOPE, SCOPE],
    key: "optional",
    status: 204,
    request: () => ({ method: "DELETE", path: "/api/v1/sessions" }),
    input: () => ({}),
  },
} as const satisfies Readonly<Record<string, Pinned>>;

const named = (outcomes: ReadonlyArray<string>) =>
  CALLERS.map(({ name }, column) => [name, outcomes[column]]);

it("has a row for every action of the app, and no other", () => {
  expect(Object.keys(MATRIX).toSorted()).toEqual(
    manifestOf(app)
      .actions.map(({ name }) => name)
      .toSorted(),
  );
});

const DOORS: ReadonlyArray<Door> = ["http", "mcp"];

const rows = Object.entries<Pinned>(MATRIX);

describe.each(DOORS)("who may do what over %s", (at) => {
  it.each(rows)("%s", async (name, pinned) => {
    expect(await outcomesOf({ name, ...pinned }, at, pinned.key !== "none")).toEqual(
      named(pinned[at]),
    );
  });

  const writes = rows.filter(([, { key }]) => key !== "none");

  it.each(writes)("%s, without a key", async (name, { key, ...pinned }) => {
    // The key is asked for after who calls, and before the check against bots.
    const withoutKey = pinned[at].map((outcome) =>
      key === "required" && (outcome === RAN || outcome === BOT) ? KEY : outcome,
    );

    expect(await outcomesOf({ name, ...pinned }, at, false)).toEqual(named(withoutKey));
  });
});
