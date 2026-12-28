import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { HostEnv } from "../../hosting/host.ts";
import { createApp } from "../../src/server/app/app.ts";
import { signedInArea } from "../../src/server/app/areas.ts";
import { serve } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { emailLayer } from "../../src/server/business/email/email.ts";
import { recordSpans } from "../contracts/tracing.ts";
import { createBoards } from "../support/boards.ts";
import { SESSION } from "../support/cookies.ts";
import { PROVIDER } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const off = { ...testDependencies(), signIn: null };

// What the server gets when no provider is set.
const bareEnv = () => {
  const { API_LIMITER, IP_LIMITER, APP_ORIGIN, VERSION } = testEnv();

  return { API_LIMITER, IP_LIMITER, APP_ORIGIN, VERSION };
};

describe("an app where nobody signs in", () => {
  const app = createApp(off);

  it.each([
    ["GET", "/auth/login"],
    ["GET", "/auth/callback?code=a&state=b"],
    ["POST", "/auth/logout"],
    ["GET", "/api/v1/me"],
  ])("has no %s %s, also with a credential", async (method, path) => {
    const headers = {
      authorization: `Bearer ${await signToken("ana")}`,
      "sec-fetch-site": "same-origin",
    };

    expect((await app.request(path, { method }, bareEnv())).status).toBe(404);
    expect((await app.request(path, { method, headers }, bareEnv())).status).toBe(404);
  });

  it("registers no route for sign-in", () => {
    expect(app.routes.filter(({ path }) => path.startsWith("/auth"))).toEqual([]);
  });

  it("is up", async () => {
    expect((await app.request("/api/health/ready", {}, bareEnv())).status).toBe(200);
  });

  it("does not start with an action that needs someone signed in", () => {
    const { routes } = createBoards();

    expect(() => createShell(off, routes(off))).toThrow(
      "Sign-in is off, but these actions need someone signed in: delete_board, list_boards, open_board, rename_board. Set SIGN_IN in settings.ts, or allow anyone.",
    );
  });

  it("does not start with a page that runs such an action either", () => {
    const { ready } = createBoards();

    const boardPage = new Hono<AppEnv>().route(
      "/boards",
      signedInArea(null).get("/", serve(ready.listBoards, { respond: (c) => c.body(null, 200) })),
    );

    expect(() => createShell(off, new Hono<AppEnv>(), boardPage)).toThrow(
      "Sign-in is off, but these actions need someone signed in: list_boards.",
    );
  });

  it("runs its public actions", async () => {
    const { routes } = createBoards();
    const publicOnly = new Hono<AppEnv>();

    for (const { method, path, handler } of routes(off).routes) {
      if (path.startsWith("/public/")) {
        publicOnly.on([method], [path], handler);
      }
    }

    const response = await createShell(off, publicOnly).request(
      "/api/public/results",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: '{"text":"hello"}',
      },
      bareEnv(),
    );

    expect(response.status).toBe(201);
  });
});

const answersWith = async (change: Partial<HostEnv>) => {
  const env = { ...testEnv(), ...change };
  const headers = { authorization: `Bearer ${await signToken("ana")}` };
  const session = { cookie: `${SESSION}=any` };
  const app = createApp(testDependencies());

  const events = captureEvents();
  const ready = await app.request("/api/health/ready", {}, env);
  const { status, database, settings } = events.last();

  return {
    ready: await ready.text(),
    log: { status, database, settings },
    others: [
      (await app.request("/api/v1/me", { headers }, env)).status,
      (await app.request("/api/v1/me", { headers: session }, env)).status,
      (await app.request("/auth/login", {}, env)).status,
    ],
  };
};

const refusalFor = (setting: string) => ({
  ready: '{"status":"not ready"}',
  log: {
    status: 503,
    database: "ready",
    settings: expect.stringMatching(new RegExp(`^${RegExp.escape(setting)} `, "u")),
  },
  others: [500, 500, 500],
});

describe("an app where sign-in is on but half set", () => {
  it.each([
    ["AUTH_PROVIDERS", ""],
    ["AUTH_PROVIDERS", undefined],
    ["AUTH_PROVIDERS", "[]"],
    ["AUTH_CLIENT_SECRET", ""],
    ["AUTH_CLIENT_SECRET", " \n"],
    ["APP_ORIGIN", "not-a-url"],
    ["APP_ORIGIN", "http://app.test"],
    ["APP_ORIGIN", "https://app.test/"],
    ["APP_ORIGIN", "https://app.test/app"],
    ["APP_ORIGIN", "app.test:443"],
  ] as const)("is not ready and refuses everyone when %s is %j", async (name, value) => {
    expect(await answersWith({ [name]: value })).toEqual(refusalFor(name));
  });

  const SECOND = { ...PROVIDER, issuer: "https://quay.test/" };

  it.each([
    ["issuer", { issuer: "http://harbor.test/" }],
    ["issuer", { issuer: "" }],
    ["issuer", { issuer: undefined }],
    ["jwksUrl", { jwksUrl: "http://harbor.test/jwks" }],
    ["jwksUrl", { jwksUrl: undefined }],
    ["audience", { audience: PROVIDER.clientId }],
    ["audience", { audience: undefined }],
    ["clientId", { clientId: undefined }],
    ["clientId", { clientId: `${testEnv().APP_ORIGIN}/mcp` }],
    ["idTokenAlgorithm", { idTokenAlgorithm: "none" }],
    ["idTokenAlgorithm", { idTokenAlgorithm: undefined }],
    ["registration", { registration: "closed" }],
    ["registration", { registration: undefined }],
    ["scopes", { scopes: undefined }],
    ["scopes", { scopes: "read write" }],
    ["scopes", { scopes: { write: "write" } }],
    ["scopes", { scopes: { read: "read", write: "" } }],
    ["scopes", { scopes: { read: "all", write: "all" } }],
    ["scopes", { scopes: { read: "read", write: "read write" } }],
    ["scopes", { scopes: { read: 'a"b', write: "write" } }],
    ["scopes", { scopes: { read: "read", write: "a\\b" } }],
    ["scopes", { scopes: { read: "read", write: "write", admin: "x" } }],
  ])("is not ready when the %s of any provider is wrong: %o", async (field, change) => {
    const lists = [
      [[{ ...PROVIDER, ...change }], 0],
      [[{ ...PROVIDER, ...change }, SECOND], 0],
      [[PROVIDER, { ...SECOND, ...change }], 1],
    ] as const;

    const answers = await Promise.all(
      lists.map(([list]) => answersWith({ AUTH_PROVIDERS: JSON.stringify(list) })),
    );

    expect(answers).toEqual(lists.map(([, at]) => refusalFor(`AUTH_PROVIDERS[${at}].${field}`)));
  });

  it("is ready when the audience of the API is the address of the MCP door", async () => {
    const provider = { ...PROVIDER, audience: `${testEnv().APP_ORIGIN}/mcp` };
    const { ready } = await answersWith({ AUTH_PROVIDERS: JSON.stringify([provider]) });

    expect(ready).toContain('"status":"ready"');
  });

  it("is not ready with one issuer two times, also with no last slash", async () => {
    const list = JSON.stringify([PROVIDER, { ...PROVIDER, issuer: "https://idp.test" }]);

    expect(await answersWith({ AUTH_PROVIDERS: list })).toEqual(
      refusalFor("AUTH_PROVIDERS[1].issuer"),
    );
  });

  it("never says the name of an unknown field in the log or the trace", async () => {
    const { spans, tracing } = recordSpans();
    const events = captureEvents();
    const app = createApp({ ...testDependencies(), tracing });
    const second = { ...SECOND, "https://login.quay.example/?key=private": "x", extra: "all" };
    const env = { ...testEnv(), AUTH_PROVIDERS: JSON.stringify([PROVIDER, second]) };
    const settings = "AUTH_PROVIDERS[1] has an unknown field";

    expect((await app.request("/api/health/ready", {}, env)).status).toBe(503);
    expect(events.last()).toMatchObject({ settings });
    expect(spans.map(({ name, attributes }) => [name, attributes.get("settings")])).toEqual([
      ["readiness", settings],
    ]);
    expect(events.text()).not.toMatch(/quay|private|extra/u);
  });
});

it.each(["https://app.test", "http://127.0.0.1:4173", "http://[::1]:5173"])(
  "is ready when the app is at %s",
  async (APP_ORIGIN) => {
    const app = createApp(testDependencies());

    expect((await app.request("/api/health/ready", {}, { ...testEnv(), APP_ORIGIN })).status).toBe(
      200,
    );
  },
);

// Such an address parses, with its host as the scheme.
it.each(["app.test:443", "localhost:5173"])(
  "is not ready, and says why, when the address of the app is %s",
  async (APP_ORIGIN) => {
    const events = captureEvents();
    const app = createApp(testDependencies());
    const ready = await app.request("/api/health/ready", {}, { ...testEnv(), APP_ORIGIN });

    expect(ready.status).toBe(503);
    expect(events.last()["settings"]).toMatch(/^APP_ORIGIN must be an https origin/u);
  },
);

it("is not ready when the check against bots is on and has no secret", async () => {
  const { spans, tracing } = recordSpans();
  const app = createApp({ ...off, tracing, botCheck: () => Promise.resolve(true) });

  const ready = (TURNSTILE_SECRET_KEY: string) =>
    app.request("/api/health/ready", {}, { ...bareEnv(), TURNSTILE_SECRET_KEY });

  expect((await ready(" ")).status).toBe(503);
  expect(spans.map(({ name, attributes }) => [name, Object.fromEntries(attributes)])).toEqual([
    ["readiness", { database: "ready", settings: "TURNSTILE_SECRET_KEY is empty" }],
  ]);
  expect((await ready("set")).status).toBe(200);
});

it("is not ready when mail is on and has no key", async () => {
  const app = createApp({ ...off, email: () => emailLayer(null) });

  const ready = (RESEND_API_KEY: string) =>
    app.request("/api/health/ready", {}, { ...bareEnv(), RESEND_API_KEY });

  expect((await ready(" ")).status).toBe(503);
  expect((await ready("set")).status).toBe(200);
});
