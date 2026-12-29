import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { Effect, Layer } from "effect";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import { SERVER_PATHS } from "../../hosting/host.ts";
import en from "../../messages/en.json" with { type: "json" };
import { createApp } from "../../src/server/app/app.ts";
import { createJobRunner, readyJobs } from "../../src/server/app/jobs.ts";
import { manifestOf } from "../../src/server/app/manifest.ts";
import { isMiddleware } from "../../src/server/app/middleware/known.ts";
import { stripePayments } from "../../src/server/app/stripe.ts";
import { declaredActions } from "../../src/server/business/action/action.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import {
  declaredEmails,
  Email,
  EmailAddress,
  emailLayer,
} from "../../src/server/business/email/email.ts";
import { declaredJobs } from "../../src/server/business/jobs/jobs.ts";
import type { MemberStoreContract } from "../../src/server/business/members/members.ts";
import { orders } from "../../src/server/business/orders/ready.ts";
import type { TenantStoreContract } from "../../src/server/business/tenants/tenants.ts";
import { newPublicId } from "../../src/server/foundation/ids.ts";
import { onceActions } from "../contracts/once-actions.ts";
import { onceWithoutContract } from "../contracts/once.ts";
import { SESSION } from "../support/cookies.ts";
import { jsonOf } from "../support/http.ts";
import { requestsTo } from "../support/requests.ts";
import { codesWithoutText } from "../support/route-inventory.ts";
import {
  signToken as token,
  memoryServices,
  testApp,
  testDependencies,
  testEnv,
} from "../support/server.ts";

// A new public route must be added here on purpose, in review.
const PUBLIC_ROUTES = new Set([
  "GET /api/health/live",
  "GET /api/health/ready",
  "GET /up",
  "GET /version.json",
  "POST /api/events",
  "POST /api/events/named",
  "GET /assets/*",
  "GET /api/openapi.json",
  "GET /api/actions.md",
  // The tools are the actions, so the gate decides there too.
  "POST /mcp",
  "GET /mcp",
  "DELETE /mcp",
  "GET /.well-known/oauth-protected-resource/mcp",
  // Only a body that Stripe signed counts, and the answer has no body.
  "POST /api/stripe/webhook",
  // These set or clear cookies. They never return user data.
  "GET /auth/login",
  "GET /auth/callback",
  "POST /auth/logout",
]);

// Everything else a caller can do is an action.
const PLAIN_ROUTES = new Set([...PUBLIC_ROUTES, "GET /api/v1/me"]);

const privateRoutesOf = (app: ReturnType<typeof createApp>): ReadonlyArray<string> => {
  const { actions, pages, plain } = manifestOf(app);

  const inApi = actions.map(({ allowed, route: { method, path } }) => ({
    allowed,
    route: `${method} ${path.replaceAll(/\{(\w+)\}/gu, ":$1")}`,
  }));

  const ofActions = [...inApi, ...pages].flatMap(({ allowed, route }) =>
    allowed === "anyone" ? [] : [route],
  );

  return [...ofActions, ...plain].filter((route) => !PUBLIC_ROUTES.has(route));
};

const BUSINESS = join(import.meta.dirname, "../../src/server/business");

const loadFeatures = () =>
  Promise.all(
    globSync("*/*.ts", { cwd: BUSINESS }).map(
      (path) => import(pathToFileURL(join(BUSINESS, path)).href),
    ),
  );

describe("route inventory", () => {
  const app = createApp({ ...testDependencies(), payments: stripePayments() });

  it("refuses every non-public route without credentials", async () => {
    const results = await Promise.all(
      privateRoutesOf(app).map(async (route) => {
        const [method = "GET", path = "/"] = route.split(" ");

        const response = await app.request(
          path,
          {
            method,
            headers: { "content-type": "application/json" },
            body: method === "GET" ? null : "{}",
          },
          testEnv(),
        );

        return `${route} -> ${response.status}`;
      }),
    );

    expect(results.filter((line) => !line.endsWith("-> 401"))).toEqual([]);
    expect(results.length).toBeGreaterThan(0);
  });

  it("hides every tenant from someone outside it", async () => {
    const send = async (user: string, path: string, method: string, name?: string) =>
      app.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${await token(user)}`,
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          body: method === "GET" ? null : JSON.stringify({ name }),
        },
        testEnv(),
      );

    const made = await send("ana", "/api/v1/tenants", "POST", "Acme");
    const { id } = await jsonOf<{ id: string }>(made);
    const routes = privateRoutesOf(app).filter((route) => route.includes("/:tenantId"));

    const results = await Promise.all(
      routes.map(async (route) => {
        const [method = "GET", path = "/"] = route.split(" ");
        const { status } = await send("zoe", path.replace(":tenantId", id), method);

        return `${route} -> ${status}`;
      }),
    );

    expect(results.filter((line) => !line.endsWith("-> 404"))).toEqual([]);
    expect(results.length).toBeGreaterThan(0);
  });

  // On Cloudflare a route outside of the list would give a file instead.
  it("has every route in the list that sends a request to the server", () => {
    const starts = SERVER_PATHS.map((path) => path.replace(/\*$/u, ""));
    const paths = app.routes.filter((route) => !isMiddleware(route)).map(({ path }) => path);

    expect(paths.filter((path) => !starts.some((start) => path.startsWith(start)))).toEqual([]);
  });

  it("serves every declared action, and runs no action on the plain routes", async () => {
    await loadFeatures();

    const { actions, plain } = manifestOf(app);

    expect(actions.map(({ name }) => name).toSorted()).toEqual(
      [...declaredActions()].map(({ name }) => name).toSorted(),
    );
    expect(plain).toEqual([...PLAIN_ROUTES].toSorted());
  });

  it("lets a stranger run each action for anyone, and a session each one for people", async () => {
    const { dependencies, idp } = testApp();
    const own = createApp(dependencies);
    const { send, signedIn } = requestsTo(own, idp);
    const session = await signedIn("ana", "session");
    const team = { method: "POST", json: { name: "Team" } };
    const key = { "idempotency-key": crypto.randomUUID() };
    const path = "/api/v1/tenants";
    const made = await send(path, { ...team, headers: { ...session, ...key } });
    const { id } = await jsonOf<{ id: string }>(made);
    const open = manifestOf(own).actions.filter(({ allowed }) => allowed === "anyone");

    const strangers = await Promise.all(
      open.map(({ route }) => send(`${route.path}?id=${newPublicId()}`, { method: route.method })),
    );

    expect(open.length).toBeGreaterThan(0);
    expect(strangers.map(({ status }) => status)).toEqual(open.map(() => 404));
    expect((await send(path, { headers: session })).status).toBe(200);
    expect((await send(`${path}/${id}/members`, { headers: session })).status).toBe(200);
  });

  it("proves for every `once` action that its stores keep the key", async () => {
    await loadFeatures();

    // The store has no key to keep: any key gives at most one mail a day for an address, which
    // test/contracts/payments-news.ts holds.
    const byDay = { ready: orders.resendLinks };

    expect(onceWithoutContract(declaredActions(), [...onceActions, byDay])).toEqual([]);
    expectTypeOf<Parameters<TenantStoreContract["create"]>[2]>().toEqualTypeOf<string>();
    expectTypeOf<Parameters<MemberStoreContract["add"]>[2]>().toEqualTypeOf<string>();
  });

  it("runs every job, writes every mail, and shows both in docs/system.md", async () => {
    await loadFeatures();

    const map = readFileSync(join(import.meta.dirname, "../../../../docs/system.md"), "utf8");
    const mails = [...declaredEmails().values()];

    const names = [
      ...[...declaredJobs()].map(({ name }) => name),
      ...mails.map(({ name }) => name),
    ];

    const sample = emailLayer({
      from: "a@b.example",
      replyTo: null,
      origin: "https://b.example",
      apiKey: "",
      request: () => Promise.reject(new Error("Nothing is sent")),
    });

    expect(() =>
      createJobRunner(
        { services: memoryServices(), email: null, payments: null, tracing: null },
        readyJobs,
      ),
    ).not.toThrow();
    expect(names.filter((name) => !map.includes(`\`${name}\``))).toEqual([]);

    await Effect.runPromise(
      Effect.forEach(mails, (kind) =>
        Email.use((email) =>
          email.write(kind, {
            to: EmailAddress.make("reader@b.example"),
            values: Object.fromEntries(kind.values.map((name) => [name, "1"])),
            path: "/",
          }),
        ),
      ).pipe(Effect.provide(sample)),
    );
  });

  it("has a plain text in messages/en.json for every code of an action", async () => {
    await loadFeatures();

    expect(codesWithoutText(declaredActions(), en.problem)).toEqual([]);
  });
});

const REQUIRED_HEADERS = {
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-frame-options": "SAMEORIGIN",
};

describe("security headers", () => {
  const app = createApp(testDependencies());

  it.each([
    ["a public route", "/api/health/live", 200],
    ["a 401", "/api/v1/me", 401],
    ["a 404", "/api/nothing-here", 404],
  ])("are on %s", async (_name, path, status) => {
    const response = await app.request(path, {}, testEnv());

    expect(response.status).toBe(status);
    expect(
      Object.fromEntries(Object.keys(REQUIRED_HEADERS).map((h) => [h, response.headers.get(h)])),
    ).toEqual(REQUIRED_HEADERS);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("x-request-id")).toMatch(/.+/u);
    expect(response.headers.get("x-powered-by")).toBeNull();
  });
});

class DatabaseCrash extends Error {
  override readonly name = "DatabaseCrash";
  readonly code = "08006";
}

const crash = () =>
  Effect.die(new DatabaseCrash("connect failed\n    at password=hunter2 (/srv/app.ts:12:1)"));

const captureLogs = () => {
  const lines: string[] = [];

  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });

  return lines;
};

describe("nothing secret reaches the logs or the client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never logs the bearer token or the session cookie", async () => {
    const lines = captureLogs();
    const app = createApp(testDependencies());
    const bearer = await token("ana");
    const cookie = "cookie-value-that-must-not-be-logged";

    await app.request("/api/v1/me", { headers: { authorization: `Bearer ${bearer}` } }, testEnv());
    await app.request("/api/v1/me", { headers: { cookie: `${SESSION}=${cookie}` } }, testEnv());

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter((line) => line.includes(bearer) || line.includes(cookie))).toEqual([]);
  });

  it("answers a crash with a generic 500, and logs where it broke but never the message", async () => {
    const lines = captureLogs();

    const crashing = Layer.succeed(SessionStore)({
      saveAttempt: crash,
      takeAttempt: crash,
      insert: crash,
      find: crash,
      touch: crash,
      removeAll: crash,
      removeAllOf: crash,
      removeUnused: crash,
      purgeSessions: crash,
      purgeAttempts: crash,
      removeSome: crash,
      removeAttempts: crash(),
    });

    const response = await createApp(testDependencies(crashing)).request(
      "/api/v1/me",
      { headers: { cookie: `${SESSION}=any` } },
      testEnv(),
    );

    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("/srv/");
    expect(JSON.parse(body)).toMatchObject({ status: 500, traceId: expect.any(String) });

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("hunter2");
    expect(lines[0]).not.toContain("/srv/");
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      error_name: "DatabaseCrash",
      error_code: "08006",
      error_stack: expect.stringContaining("contract.test.ts:"),
    });
  });
});
