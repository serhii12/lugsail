import { Layer, Schema } from "effect";

import { createApp } from "../../src/server/app/app.ts";
import type { AppServices, ServicesFactory } from "../../src/server/app/services.ts";
import type { IdempotencyStore } from "../../src/server/business/idempotency/idempotency.ts";
import type { Member, MemberStore } from "../../src/server/business/members/members.ts";
import type { Tenant } from "../../src/server/business/tenants/tenants.ts";
import { jsonOf } from "./http.ts";
import { type Era, mcpTo, tokenFor } from "./mcp.ts";
import { requestsTo, type Sent, type SignIn } from "./requests.ts";
import { APP_ORIGIN, signToken, testApp } from "./server.ts";

const AuditRow = Schema.Struct({
  name: Schema.String,
  agentClientId: Schema.NullOr(Schema.String),
});

type AuditRow = typeof AuditRow.Type;

export const decodeAudit = Schema.decodeUnknownSync(Schema.Array(AuditRow));

export interface Database {
  readonly services: ServicesFactory;
  // The audit events of a tenant, oldest first.
  readonly audit: (tenantId: string) => Promise<ReadonlyArray<AuditRow>>;
}

export const eventsOf = async (
  { audit }: Database,
  tenantId: string,
): Promise<ReadonlyArray<string>> => (await audit(tenantId)).map(({ name }) => name);

// Takes the place of a service of the database, and may use the real one.
type More =
  | Layer.Layer<never>
  | Layer.Layer<IdempotencyStore>
  | Layer.Layer<MemberStore, never, AppServices>;

// What the provider calls each user of `newPeople`.
const subjects = new Map<string, string>();

// New users of the app, by their IDs, in the order in which the app lists them. `openApp` signs each one
// in by that ID.
export const newPeople = async (database: Database): Promise<[string, string, string, string]> => {
  const { dependencies, idp } = testApp();
  const { idOf } = requestsTo(createApp({ ...dependencies, services: database.services }), idp);

  const make = async () => {
    const subject = `person|${crypto.randomUUID()}`;
    const id = await idOf(subject);

    subjects.set(id, subject);

    return id;
  };

  const [a = "", b = "", c = "", d = ""] = (
    await Promise.all([make(), make(), make(), make()])
  ).toSorted();

  return [a, b, c, d];
};

const subjectOf = (user: string): string => {
  const subject = subjects.get(user);

  if (subject === undefined) {
    throw new Error("Only a user of newPeople can sign in here");
  }

  return subject;
};

export const openApp = (database: Database, more: More = Layer.empty) => {
  const { dependencies, idp } = testApp();

  const services: ServicesFactory = (env) => {
    const live = database.services(env);

    return Layer.merge(live, Layer.provide(more, live));
  };

  const app = createApp({ ...dependencies, services });
  const { send, signedIn } = requestsTo(app, idp);

  const door = mcpTo(send);
  const signIns = new Map<string, ReturnType<typeof signedIn>>();

  // One sign-in for each person, so that requests at once really start together.
  const credentials = (user: string, how: SignIn) => {
    const found = signIns.get(user + how) ?? signedIn(subjectOf(user), how);

    signIns.set(user + how, found);

    return found;
  };

  // A new sign-in, also of someone who has one already.
  const signInAs = (user: string) => signedIn(subjectOf(user), "session");

  const request = (path: string, sent: Sent, signedInAs: Readonly<Record<string, string>>) =>
    send(`/api/v1/tenants${path}`, {
      ...sent,
      headers: { "idempotency-key": crypto.randomUUID(), ...sent.headers, ...signedInAs },
    });

  const as = async (user: string, path: string, sent: Sent = {}, how: SignIn = "session") =>
    request(path, sent, await credentials(user, how));

  // The same with a token of this client.
  const asClient = async (client: string, user: string, path: string, sent: Sent = {}) =>
    request(path, sent, {
      authorization: `Bearer ${await signToken(subjectOf(user), { claims: { client_id: client } })}`,
    });

  // The same over the MCP door, with the claims of a token.
  const tool = async (
    user: string,
    name: string,
    input: Parameters<typeof door.call>[1],
    { era, ...claims }: Readonly<Record<string, string>> & { readonly era?: Era } = {},
  ) =>
    door.call(name, input, {
      headers: await tokenFor(subjectOf(user), APP_ORIGIN, claims),
      ...(era !== undefined && { era }),
    });

  const create = async (user: string, name = "Acme"): Promise<Tenant> =>
    jsonOf<Tenant>(await as(user, "", { method: "POST", json: { name } }, "token"));

  const add = (by: string, id: string, userId: string, role: Member["role"]) =>
    role === "owner"
      ? as(by, `/${id}/owners`, { method: "POST", json: { userId } })
      : as(by, `/${id}/members`, { method: "POST", json: { userId, role } }, "token");

  const membersOf = async (by: string, id: string) =>
    (await jsonOf<{ members: ReadonlyArray<Member> }>(await as(by, `/${id}/members`))).members;

  const tenantsOf = async (user: string) =>
    (await jsonOf<{ tenants: ReadonlyArray<Tenant> }>(await as(user, "", {}, "token"))).tenants;

  return { app, as, asClient, tool, create, add, credentials, membersOf, tenantsOf, signInAs };
};
