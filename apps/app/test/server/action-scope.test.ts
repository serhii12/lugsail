import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { SignInProvider } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import {
  action,
  type Agent,
  execute,
  implement,
  noInput,
} from "../../src/server/business/action/action.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { AGENT, callFrom, userCalled } from "../support/calls.ts";
import { jsonOf } from "../support/http.ts";
import { fakeIssuer, type FakeIssuer, PROVIDER } from "../support/idp.ts";
import { codeOf, requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

type Claims = Readonly<Record<string, Schema.Json | undefined>>;

const harbor = await fakeIssuer(PROVIDER);

const quay = await fakeIssuer({
  ...PROVIDER,
  issuer: "https://quay.test/",
  jwksUrl: "https://quay.test/jwks",
  scopes: { read: "api/read", write: "api/write" },
});

const { dependencies, idp } = testApp(undefined, undefined, [harbor, quay]);
const app = createApp(dependencies);

const openWith = (...providers: ReadonlyArray<SignInProvider>) =>
  requestsTo(app, idp, { AUTH_PROVIDERS: JSON.stringify(providers) }, harbor.signToken);

const { send, signedIn } = openWith(harbor.provider, quay.provider);

const bearer = async (claims: Claims, issuer: FakeIssuer = harbor) => ({
  authorization: `Bearer ${await issuer.signToken("ana", { claims })}`,
});

const TENANTS = "/api/v1/tenants";
const LIST = [TENANTS, {}] as const;
const SIGN_OUT = ["/api/v1/sessions", { method: "DELETE" }] as const;

const make = async (issuer: FakeIssuer): Promise<string> => {
  const made = await send(TENANTS, {
    method: "POST",
    json: { name: "Acme" },
    headers: { ...(await bearer({}, issuer)), "idempotency-key": crypto.randomUUID() },
  });

  return (await jsonOf<{ id: string }>(made)).id;
};

const answerTo = async (response: Response) => ({
  status: response.status,
  code: response.ok ? null : await codeOf(response),
  asks: response.headers.get("www-authenticate"),
});

const mayBe = async (claims: Claims) => {
  const response = await send("/api/v1/me", { headers: await bearer(claims) });

  return response.ok
    ? (await jsonOf<{ agent: { may: string } }>(response)).agent.may
    : response.status;
};

describe("a token that may only read", () => {
  it.each([
    ["one provider", harbor, { scope: "read" }, "write"],
    ["another, by its own names", quay, { scope: "openid api/read" }, "api/write"],
  ])("reads, and is told the scope to write at %s", async (_name, issuer, claims, scope) => {
    const headers = await bearer(claims, issuer);
    const rename = { method: "PATCH", json: { name: "New", version: 1 } };

    const refused = {
      status: 403,
      code: "insufficient-scope",
      asks: `Bearer error="insufficient_scope", scope="${scope}"`,
    };

    expect((await send(LIST[0], { headers })).status).toBe(200);
    expect(await answerTo(await send(SIGN_OUT[0], { ...SIGN_OUT[1], headers }))).toEqual(refused);
    expect(
      await answerTo(await send(`${TENANTS}/${await make(issuer)}`, { ...rename, headers })),
    ).toEqual(refused);
  });
});

describe("what the scopes of a token allow", () => {
  it.each<[string, Claims, string | number]>([
    ["write, which includes read", { scope: "write" }, "write"],
    ["both, among others", { scope: "openid read write email" }, "write"],
    ["read in a text of scp", { scope: undefined, scp: "openid read" }, "read"],
    ["read in a list of scp", { scope: undefined, scp: ["openid", "read"] }, "read"],
    ["the same in both claims", { scope: "write read", scp: ["read", "write"] }, "write"],
    ["no claim", { scope: undefined }, "nothing"],
    ["an empty text", { scope: "" }, "nothing"],
    ["a longer word", { scope: "bread writer read:all" }, "nothing"],
    ["upper case", { scope: "READ Write" }, "nothing"],
    ["two names in one item of a list", { scope: undefined, scp: ["read write"] }, "nothing"],
    ["the names of another provider", { scope: "api/read api/write" }, "nothing"],
    ["two claims that disagree", { scope: "read", scp: ["read", "write"] }, 401],
    ["two claims, one of them empty", { scope: "write", scp: [] }, 401],
    ["a scope that is no text", { scope: ["write"] }, 401],
    ["a list with a number", { scope: undefined, scp: ["write", 1] }, 401],
  ])("with %s", async (_case, claims, may) => {
    expect(await mayBe(claims)).toBe(may);
  });

  it("is everything when its provider has no scopes, and only at that one", async () => {
    const off = openWith({ ...harbor.provider, scopes: null }, quay.provider);

    const [open, other] = await Promise.all(
      [harbor, quay].map(async (issuer) =>
        off.send(SIGN_OUT[0], { ...SIGN_OUT[1], headers: await bearer({ scope: "x" }, issuer) }),
      ),
    );

    expect([open?.status, other?.status]).toEqual([204, 403]);
  });

  it("never matters to a person in a browser", async () => {
    const headers = await signedIn("ana", "session");

    expect((await send(SIGN_OUT[0], { ...SIGN_OUT[1], headers })).status).toBe(204);
  });
});

describe("a token with no right", () => {
  it.each([
    ["no client", { client_id: undefined }, "client-required", null],
    [
      "no scope",
      { scope: "openid" },
      "insufficient-scope",
      'Bearer error="insufficient_scope", scope="read"',
    ],
    ["neither", { client_id: undefined, scope: undefined }, "client-required", null],
  ])("and %s learns nothing about a tenant", async (_case, claims, code, asks) => {
    const own = await make(harbor);
    const headers = await bearer(claims);

    const stranger = await jsonOf<{ id: string }>(
      await send(TENANTS, {
        method: "POST",
        json: { name: "Other" },
        headers: { ...(await signedIn("zoe", "session")), "idempotency-key": crypto.randomUUID() },
      }),
    );

    const paths = [own, stranger.id, crypto.randomUUID(), "not-an-id"].map((id) => `/${id}`);

    const answers = await Promise.all(
      ["", ...paths].map(async (path) => answerTo(await send(`${TENANTS}${path}`, { headers }))),
    );

    expect(answers).toEqual(answers.map(() => ({ status: 403, code, asks })));
  });
});

const plain = {
  does: "Do it.",
  allowed: "signed-in",
  input: noInput,
  output: Schema.Null,
  refuses: [],
} as const;

const actions = {
  look: action({ ...plain, name: "look_up" }),
  record: action({ ...plain, name: "record_it", records: "it.recorded" }),
  repeat: action({ ...plain, name: "do_once", once: true }),
  spend: action({ ...plain, name: "spend_it", costs: true }),
  decide: action({ ...plain, name: "decide_it", confirm: true }),
};

const nothing = () => Effect.succeed(null);

const ready = implement(actions, {
  look: nothing,
  record: nothing,
  repeat: nothing,
  spend: nothing,
  decide: nothing,
});

const READER: Agent = { ...AGENT, may: "read" };

const attempt = (name: keyof typeof ready, readOnly: boolean, agent: Agent | null) => {
  const call = {
    ...callFrom("http", "token", "owner"),
    caller: { door: "http", user: { ...userCalled("ana"), agent }, membership: null },
    readOnly,
  } as const;

  const run = {
    look: () => execute(ready.look, call, {}),
    record: () => execute(ready.record, call, {}),
    repeat: () => execute(ready.repeat, call, {}),
    spend: () => execute(ready.spend, call, {}),
    decide: () => execute(ready.decide, call, {}),
  }[name];

  return Effect.runPromise(
    run().pipe(
      Effect.as("ran"),
      Effect.catchTag("Refused", ({ code, needs }) => Effect.succeed([code, needs].join(" "))),
      Effect.provide(memoryIdempotencyStore()),
    ),
  );
};

describe("a door that calls everything a read", () => {
  it.each(["record", "repeat", "spend", "decide"] as const)(
    "does not help a token that may only read to %s",
    async (name) => {
      expect(await attempt(name, true, READER)).toBe("insufficient-scope write");
      expect(await attempt(name, true, AGENT)).toBe(
        name === "decide" ? "needs-confirmation " : "ran",
      );
      expect(await attempt(name, true, null)).toBe("ran");
    },
  );

  it("is believed for an action with none of the marks", async () => {
    expect([await attempt("look", true, READER), await attempt("look", false, READER)]).toEqual([
      "ran",
      "insufficient-scope write",
    ]);
  });
});
