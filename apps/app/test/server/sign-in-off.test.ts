import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { signedInArea } from "../../src/server/app/areas.ts";
import { serve } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { emailLayer } from "../../src/server/business/email/email.ts";
import { recordSpans } from "../contracts/tracing.ts";
import { createBoards } from "../support/boards.ts";
import { SESSION } from "../support/cookies.ts";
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

describe("an app where sign-in is on but half set", () => {
  it.each([
    ["AUTH_ISSUER", ""],
    ["AUTH_ISSUER", "http://auth.test/"],
    ["AUTH_CLIENT_SECRET", ""],
    ["AUTH_CLIENT_SECRET", " \n"],
    ["AUTH_ID_TOKEN_ALG", undefined],
    ["APP_ORIGIN", "not-a-url"],
    ["APP_ORIGIN", "http://app.test"],
    ["APP_ORIGIN", "https://app.test/"],
    ["APP_ORIGIN", "https://app.test/app"],
  ] as const)("is not ready and refuses everyone when %s is %j", async (name, value) => {
    const env = { ...testEnv(), [name]: value };
    const headers = { authorization: `Bearer ${await signToken("ana")}` };
    const session = { cookie: `${SESSION}=any` };
    const app = createApp(testDependencies());

    const events = captureEvents();
    const ready = await app.request("/api/health/ready", {}, env);

    expect(await ready.text()).toBe('{"status":"not ready"}');
    expect(events.last()).toMatchObject({
      status: 503,
      database: "ready",
      settings: expect.stringMatching(new RegExp(`^${name} `, "u")),
    });
    expect((await app.request("/api/v1/me", { headers }, env)).status).toBe(500);
    expect((await app.request("/api/v1/me", { headers: session }, env)).status).toBe(500);
    expect((await app.request("/auth/login", {}, env)).status).toBe(500);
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
