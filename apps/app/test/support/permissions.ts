import { Layer } from "effect";

import { createApp } from "../../src/server/app/app.ts";
import { stripePayments } from "../../src/server/app/stripe.ts";
import type { Door } from "../../src/server/business/action/action.ts";
import { insertJob, type JobRows } from "../../src/server/business/jobs/internal/stores/memory.ts";
import type { Rows as OrderRows } from "../../src/server/business/orders/internal/stores/memory.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { assertStatus, jsonOf } from "./http.ts";
import { mcpTo, readResult, tokenFor } from "./mcp.ts";
import { memoryShop } from "./memory-shop.ts";
import { requestsTo, type Sent } from "./requests.ts";
import { APP_ORIGIN, signToken, testApp } from "./server.ts";

export type { Door };

export const RAN = "ran";

type Person = "owner" | "admin" | "member" | "outsider";

interface CallerKind {
  readonly name: string;
  readonly who: Person | null;
  readonly by: "session" | "write" | "read" | "openid";
}

export const CALLERS: ReadonlyArray<CallerKind> = [
  { name: "nobody", who: null, by: "session" },
  { name: "a session as owner", who: "owner", by: "session" },
  { name: "a session as admin", who: "admin", by: "session" },
  { name: "a session as member", who: "member", by: "session" },
  { name: "a session from outside", who: "outsider", by: "session" },
  { name: "a write token as owner", who: "owner", by: "write" },
  { name: "a write token as admin", who: "admin", by: "write" },
  { name: "a write token as member", who: "member", by: "write" },
  { name: "a write token from outside", who: "outsider", by: "write" },
  { name: "a read token as owner", who: "owner", by: "read" },
  { name: "a token as owner with no scope of ours", who: "owner", by: "openid" },
];

interface World {
  readonly tenant: string;
  readonly ids: Readonly<Record<Person | "otherOwner" | "otherMember", string>>;
  readonly job: string;
  readonly order: string;
}

export interface Asks {
  // What HTTP answers when the action ran.
  readonly status: number;
  readonly request: (world: World) => Sent & { readonly path: string };
  readonly input: (world: World) => Readonly<Record<string, string | number>>;
}

interface Named extends Asks {
  readonly name: string;
}

const orderRows: OrderRows = new Map();
const jobRows: JobRows = new Map();
const shop = memoryShop(orderRows, jobRows);
const { dependencies, idp } = testApp();

export const app = createApp({
  ...dependencies,
  services: (env) => Layer.merge(dependencies.services(env), shop),
  payments: stripePayments(() => Promise.reject(new Error("Nothing asks Stripe"))),
  botCheck: () => Promise.resolve(false),
});

const { send, signedIn, idOf } = requestsTo(app, idp);
const { call } = mcpTo(send);

const TENANTS = "/api/v1/tenants";

const newKey = () => ({ "idempotency-key": crypto.randomUUID() });

const saveJob = () => {
  const id = newPublicId();

  insertJob(jobRows, {
    id,
    name: "send_email",
    cause: id,
    input: "{}",
    steps: [{ name: "write_mail", timeoutMs: 5_000 }],
    now: Date.now(),
  });

  return id;
};

const saveOrder = () => {
  const id = newPublicId();

  orderRows.set(id, {
    order: {
      id,
      action: "buy_result",
      input: "{}",
      title: "Result",
      page: `/r?id=${id}`,
      backTo: "/",
      makes: "send_email",
      amount: 900,
      currency: "usd",
      status: "paid",
      version: 2,
      checkoutSessionId: null,
      email: null,
      jobId: null,
    },
    requestKey: id,
    paymentId: null,
    askedAt: null,
    createdAt: Date.now(),
    paidAt: Date.now(),
    otherPayments: [],
    events: [],
  });

  return id;
};

// A new tenant with new people for each call, because many of the actions change who is in it.
const newWorld = async () => {
  const run = crypto.randomUUID();
  const subjectOf = (name: string) => `${name}|${run}`;
  const owner = await signedIn(subjectOf("owner"), "session");

  const post = async (path: string, json: Readonly<Record<string, string>>) => {
    const response = await send(path, {
      method: "POST",
      json,
      headers: { ...owner, ...newKey() },
    });

    assertStatus(response, 201);

    return response;
  };

  const { id: tenant } = await jsonOf<{ id: string }>(await post(TENANTS, { name: "Acme" }));

  const ids = {
    owner: await idOf(subjectOf("owner")),
    admin: await idOf(subjectOf("admin")),
    member: await idOf(subjectOf("member")),
    outsider: await idOf(subjectOf("outsider")),
    otherOwner: await idOf(subjectOf("otherOwner")),
    otherMember: await idOf(subjectOf("otherMember")),
  };

  const members = `${TENANTS}/${tenant}/members`;

  await post(members, { userId: ids.admin, role: "admin" });
  await post(members, { userId: ids.member, role: "member" });
  await post(members, { userId: ids.otherMember, role: "member" });
  await post(`${TENANTS}/${tenant}/owners`, { userId: ids.otherOwner });

  return { world: { tenant, ids, job: saveJob(), order: saveOrder() }, subjectOf };
};

const bearer = async (subject: string, scope: string) => ({
  authorization: `Bearer ${await signToken(subject, { claims: { scope } })}`,
});

const overHttp = async (action: Named, { who, by }: CallerKind, withKey: boolean) => {
  const { world, subjectOf } = await newWorld();
  const { path, ...sent } = action.request(world);

  const signIn = (subject: string) =>
    by === "session" ? signedIn(subject, by) : bearer(subject, by);

  const response = await send(path, {
    ...sent,
    headers: { ...(who !== null && (await signIn(subjectOf(who)))), ...(withKey && newKey()) },
  });

  if (response.ok) {
    assertStatus(response, action.status);

    return RAN;
  }

  return `${response.status} ${(await jsonOf<{ code: string }>(response)).code}`;
};

const overMcp = async (action: Named, { who, by }: CallerKind, withKey: boolean) => {
  const { world, subjectOf } = await newWorld();

  const signIn = (subject: string) =>
    by === "session" ? signedIn(subject, by) : tokenFor(subject, APP_ORIGIN, { scope: by });

  const response = await call(
    action.name,
    { ...action.input(world), ...(withKey && { idempotencyKey: crypto.randomUUID() }) },
    { headers: who === null ? {} : await signIn(subjectOf(who)) },
  );

  if (!response.ok) {
    return `${response.status} ${(await jsonOf<{ code: string }>(response)).code}`;
  }

  const { isError, value } = await readResult(response);

  return isError ? `${value.status} ${value.code}` : RAN;
};

export const outcomesOf = (action: Named, door: Door, withKey: boolean) =>
  Promise.all(
    CALLERS.map(async (caller) => [
      caller.name,
      await (door === "http" ? overHttp : overMcp)(action, caller, withKey),
    ]),
  );
