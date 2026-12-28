import { Option } from "effect";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { acceptBearer } from "../../src/server/app/middleware/authenticate.ts";
import { runEffect } from "../../src/server/app/run-effect.ts";
import { createShell } from "../../src/server/app/shell.ts";
import type { Door } from "../../src/server/business/action/action.ts";
import { Auth } from "../../src/server/business/auth/auth.ts";
import { jsonOf } from "../support/http.ts";
import { CLIENT, fakeIssuer, keysOf, PROVIDER } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { requestsTo } from "../support/requests.ts";
import { APP_ORIGIN, testApp } from "../support/server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const MCP = `${APP_ORIGIN}/mcp`;
const API = PROVIDER.audience;

const harbor = await fakeIssuer(PROVIDER);

// Asks one door who calls, and then whether the app has a user for ana.
const doorAt = (door: Door) => {
  const { dependencies, idp } = testApp(undefined, undefined, [harbor]);
  const identity = { issuer: PROVIDER.issuer, subject: "ana" };

  const api = new Hono<AppEnv>().get("/door", async (c) => {
    const answer = await acceptBearer(c, keysOf([harbor]), door);
    const { principal = null, tokenScopes = null } = c.var;

    const user = await runEffect(
      c,
      Auth.use((auth) => auth.userOf(identity, false)),
    );

    return c.json(
      { answer, agent: principal?.agent ?? null, tokenScopes, hasUser: Option.isSome(user) },
      200,
    );
  });

  const events = captureEvents();
  const { send } = requestsTo(createShell(dependencies, api), idp);

  const ask = async (
    headers: Readonly<Record<string, string>>,
    provider = PROVIDER,
    origin = APP_ORIGIN,
  ) => {
    const env = { AUTH_PROVIDERS: JSON.stringify([provider]) };
    const response = await send(`${origin}/api/door`, { headers, env });

    return { ...(await jsonOf<object>(response)), reason: events.last()["auth_error"] ?? null };
  };

  return { ask, dependencies, idp };
};

type Token = Parameters<typeof harbor.signToken>[1];

const bearer = async (token: Token) => ({
  authorization: `Bearer ${await harbor.signToken("ana", token)}`,
});

const ACCEPTED = {
  answer: "accepted",
  agent: { clientId: CLIENT, may: "write" },
  tokenScopes: PROVIDER.scopes,
  hasUser: true,
  reason: null,
};

const refusedFor = (reason: string) => ({
  answer: "refused",
  agent: null,
  tokenScopes: null,
  hasUser: false,
  reason,
});

const WRONG_AUDIENCE = "ERR_JWT_CLAIM_VALIDATION_FAILED";

it.each<[Door, string | string[]]>([
  ["mcp", MCP],
  ["mcp", ["https://quay.example/", MCP]],
  ["http", API],
])("the %s door takes a token for %j", async (door, audience) => {
  expect(await doorAt(door).ask(await bearer({ audience }))).toEqual(ACCEPTED);
});

it.each<[Door, string]>([
  ["mcp", API],
  ["mcp", `${MCP}/`],
  ["mcp", APP_ORIGIN],
  ["http", MCP],
])("the %s door refuses a token for %s", async (door, audience) => {
  expect(await doorAt(door).ask(await bearer({ audience }))).toEqual(refusedFor(WRONG_AUDIENCE));
});

it.each(["http", "mcp"] as const)(
  "the %s door takes the one token for both, when the settings say so",
  async (door) => {
    const { ask } = doorAt(door);
    const provider = { ...PROVIDER, audience: MCP };

    expect(await ask(await bearer({ audience: MCP }), provider)).toEqual(ACCEPTED);
  },
);

it("takes the audience of the MCP door from the settings, never from the request", async () => {
  const { ask } = doorAt("mcp");
  const other = "https://quay.example";
  const names = { host: "quay.example", origin: other, "x-forwarded-host": "quay.example" };

  const askThere = async (audience: string) =>
    ask({ ...names, ...(await bearer({ audience })) }, PROVIDER, other);

  expect(await askThere(`${other}/mcp`)).toEqual(refusedFor(WRONG_AUDIENCE));
  expect(await askThere(MCP)).toEqual(ACCEPTED);
});

it("refuses an ID token at the MCP door, also one that names the door", async () => {
  const { ask } = doorAt("mcp");
  const { clientId } = PROVIDER;

  expect(await ask(await bearer({ audience: clientId }))).toEqual(refusedFor(WRONG_AUDIENCE));
  expect(await ask(await bearer({ audience: [MCP, clientId] }))).toEqual(refusedFor("id_token"));
});

it("makes no user at the MCP door for a token that names two clients", async () => {
  const token = { audience: MCP, claims: { azp: "quay-cli" } };

  expect(await doorAt("mcp").ask(await bearer(token))).toEqual(refusedFor("claims"));
});

it("reads no cookie at the MCP door, also next to a bad token", async () => {
  const { ask, dependencies, idp } = doorAt("mcp");
  const app = requestsTo(createApp(dependencies), idp, {}, harbor.signToken);
  const session = await app.signedIn("ana", "session");

  // The session is good at the API.
  expect((await app.send("/api/v1/me", { headers: session })).status).toBe(200);

  const nobody = { agent: null, tokenScopes: null, hasUser: true };

  expect(await ask(session)).toEqual({ ...nobody, answer: "none", reason: null });
  expect(await ask({ ...session, ...(await bearer({ audience: API })) })).toEqual({
    ...nobody,
    answer: "refused",
    reason: WRONG_AUDIENCE,
  });
});
