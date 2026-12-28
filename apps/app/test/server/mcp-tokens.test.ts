import { expect, it } from "vite-plus/test";

import type { SignInProvider } from "../../settings.ts";
import { createApp } from "../../src/server/app/app.ts";
import { setup } from "../support/boards-client.ts";
import { TENANT } from "../support/calls.ts";
import { jsonOf } from "../support/http.ts";
import { PROVIDER } from "../support/idp.ts";
import { ERAS, mcpTo, readResult, tokenFor } from "../support/mcp.ts";
import { codeOf, requestsTo } from "../support/requests.ts";
import { APP_ORIGIN, signToken, testApp } from "../support/server.ts";

const METADATA = `${APP_ORIGIN}/.well-known/oauth-protected-resource/mcp`;

const { send, signedIn, runs } = setup();
const { call, post } = mcpTo(send);
const tokenOf = (user: string, claims = {}) => tokenFor(user, APP_ORIGIN, claims);

const challengeIn = async (response: Response) => [
  response.status,
  await codeOf(response),
  response.headers.get("www-authenticate"),
];

const SECOND = { ...PROVIDER, issuer: "https://quay.example/" };
const OTHER = { ...SECOND, scopes: { read: "api/read", write: "write" } };

const providers = (...list: ReadonlyArray<SignInProvider>) => ({
  AUTH_PROVIDERS: JSON.stringify(list),
});

it.each(ERAS)("asks a client of %s for a token, and says where to get it", async (era) => {
  const asked = `Bearer scope="read", resource_metadata="${METADATA}"`;

  expect(await challengeIn(await call("list_boards", {}, { era }))).toEqual([
    401,
    "unauthenticated",
    asked,
  ]);

  // A write names both rights, so that a client which asks for just these can still read.
  const write = await call("rename_board", { tenantId: TENANT, name: "a" }, { era });

  expect(await challengeIn(write)).toEqual([
    401,
    "unauthenticated",
    asked.replace('"read"', '"read write"'),
  ]);
});

it("runs a public tool and gives the list with no token", async () => {
  const made = await call("make_result", { text: "hi", idempotencyKey: crypto.randomUUID() });

  expect(await readResult(made)).toMatchObject({
    status: 200,
    isError: false,
    value: { text: "hi" },
  });
  expect((await post("tools/list")).status).toBe(200);
});

it("refuses a bad token at every message, also for a public tool", async () => {
  const bad = [
    { authorization: "Bearer bad" },
    { authorization: `Bearer ${await signToken("ana")}` },
    { authorization: `Bearer ${await signToken("ana", { audience: PROVIDER.clientId })}` },
  ];

  const answers = await Promise.all(
    bad.flatMap((headers) => [
      call("read_result", { id: "a".repeat(43) }, { headers }),
      post("tools/list", {}, { headers }),
    ]),
  );

  expect(await Promise.all(answers.map(challengeIn))).toEqual(
    answers.map(() => [
      401,
      "unauthenticated",
      `Bearer error="invalid_token", resource_metadata="${METADATA}"`,
    ]),
  );
});

it("never reads a cookie, and the API never takes a token for the door", async () => {
  const session = await signedIn("ana", "session");
  const token = await tokenOf("ana");

  expect((await send("/api/v1/boards", { headers: session })).status).toBe(200);
  expect((await call("list_boards", {}, { headers: session })).status).toBe(401);
  expect((await call("list_boards", {}, { headers: token })).status).toBe(200);
  expect((await send("/api/v1/boards", { headers: token })).status).toBe(401);
});

it("answers a token that may only read with a 403 that names both scopes", async () => {
  const headers = await tokenOf("olga", { scope: "read" });
  const before = runs.rename;
  const write = await call("rename_board", { tenantId: TENANT, name: "a" }, { headers });

  expect(await challengeIn(write)).toEqual([
    403,
    "insufficient-scope",
    `Bearer error="insufficient_scope", scope="read write", resource_metadata="${METADATA}"`,
  ]);
  expect(runs.rename).toBe(before);
  expect((await call("list_boards", {}, { headers })).status).toBe(200);

  const none = await call("list_boards", {}, { headers: await tokenOf("olga", { scope: "x" }) });

  expect(none.headers.get("www-authenticate")).toContain('scope="read",');
});

const INPUT = { tenantId: TENANT, name: "a" };

// The official client throws on a plain 403, and then the model never sees the code.
it.each([
  [
    "client-required",
    403,
    { user: "olga", claims: { client_id: undefined } },
    { tool: "rename_board", sent: INPUT },
  ],
  ["forbidden", 403, { user: "mia", claims: {} }, { tool: "rename_board", sent: INPUT }],
  ["not-found", 404, { user: "zoe", claims: {} }, { tool: "rename_board", sent: INPUT }],
  [
    "not-found",
    404,
    { user: "olga", claims: {} },
    { tool: "rename_board", sent: { ...INPUT, tenantId: "x" } },
  ],
  ["not-found", 404, { user: "olga", claims: {} }, { tool: "rename_board", sent: { name: "a" } }],
  ["not-found", 404, { user: "olga", claims: {} }, { tool: "open_board", sent: { id: "short" } }],
  [
    "needs-confirmation",
    403,
    { user: "olga", claims: {} },
    { tool: "delete_board", sent: { tenantId: TENANT } },
  ],
  [
    "invalid-input",
    422,
    { user: "olga", claims: {} },
    { tool: "rename_board", sent: { ...INPUT, name: 1 } },
  ],
  [
    "invalid-input",
    422,
    { user: "olga", claims: {} },
    { tool: "list_boards", sent: { tenantId: TENANT } },
  ],
  [
    "name-taken",
    409,
    { user: "olga", claims: {} },
    { tool: "rename_board", sent: { ...INPUT, name: "taken" } },
  ],
] as const)(
  "gives %s (%i) to the model, with no challenge: %o %o",
  async (code, status, { user, claims }, { tool, sent }) => {
    const response = await call(tool, sent, { headers: await tokenOf(user, claims) });
    const errors = { "invalid-input": [expect.any(Object)] };

    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await readResult(response)).toEqual({
      status: 200,
      isError: true,
      structured: undefined,
      value: {
        type: `${APP_ORIGIN}/api/actions.md#${code}`,
        status,
        code,
        errors: new Map(Object.entries(errors)).get(code) ?? null,
        traceId: expect.any(String),
      },
    });
  },
);

it("says in its metadata which address the token is for, and who gives it", async () => {
  const metadataFor = async (...list: ReadonlyArray<SignInProvider>) =>
    jsonOf<object>(await send(METADATA, { env: providers(...list) }));

  const metadata = {
    resource: `${APP_ORIGIN}/mcp`,
    authorization_servers: [PROVIDER.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: ["read"],
    resource_documentation: `${APP_ORIGIN}/api/actions.md`,
  };

  const both = [PROVIDER.issuer, SECOND.issuer];
  const { scopes_supported: _scopes, ...unnamed } = metadata;

  expect(await metadataFor(PROVIDER)).toEqual(metadata);
  expect(await metadataFor(PROVIDER, SECOND)).toEqual({ ...metadata, authorization_servers: both });
  // Nobody knows yet at which provider the client signs in.
  expect(await metadataFor(PROVIDER, OTHER)).toEqual({ ...unnamed, authorization_servers: both });
  expect(await metadataFor({ ...PROVIDER, scopes: null })).toEqual(unnamed);

  const asked = await call("list_boards", {}, { env: providers(PROVIDER, OTHER) });

  expect(asked.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${METADATA}"`);
});

it("has no metadata with sign-in off, and refuses a token without naming any", async () => {
  const { dependencies, idp } = testApp();
  const off = requestsTo(createApp({ ...dependencies, signIn: null }), idp);
  const door = mcpTo(off.send);

  expect((await off.send(METADATA)).status).toBe(404);
  expect((await door.post("tools/list")).status).toBe(200);
  expect(
    await challengeIn(await door.post("tools/list", {}, { headers: await tokenOf("ana") })),
  ).toEqual([401, "unauthenticated", 'Bearer error="invalid_token"']);
});
