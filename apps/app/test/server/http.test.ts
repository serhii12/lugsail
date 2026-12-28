import { Schema } from "effect";
import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

// The full HTTP stack in process: middleware order, real signed tokens, validation and error
// bodies. Only the storage is swapped, through layers.
import type { HostEnv, RateLimiter } from "../../hosting/host.ts";
import { createApp } from "../../src/server/app/app.ts";
import { validQuery } from "../../src/server/app/decode.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { wideEvent } from "../../src/server/app/middleware/wide-event.ts";
import { CLIENT, PROVIDER } from "../support/idp.ts";
import {
  APP_ORIGIN,
  deny,
  signToken as token,
  testDependencies,
  testEnv,
} from "../support/server.ts";

const request = (path: string, init: RequestInit = {}, env: Partial<HostEnv> = {}) =>
  createApp(testDependencies()).request(path, init, { ...testEnv(), ...env });

const bearer = (value: string): RequestInit => ({ headers: { authorization: `Bearer ${value}` } });

describe("authentication", () => {
  it("accepts a token for this API and says who the caller is", async () => {
    const app = createApp(testDependencies());

    const whoIs = async (user: string) => {
      const response = await app.request("/api/v1/me", bearer(await token(user)), testEnv());

      return { status: response.status, body: await response.json() };
    };

    const ana = await whoIs("ana");
    const raj = await whoIs("raj");

    const someone = {
      status: 200,
      body: {
        userId: expect.stringMatching(/^[\da-f-]{36}$/u),
        agent: { clientId: CLIENT, may: "write" },
      },
    };

    expect([ana, raj]).toEqual([someone, someone]);
    expect(raj).not.toEqual(ana);
    expect([await whoIs("ana"), await whoIs("raj")]).toEqual([ana, raj]);
  });

  it("rejects a request without a token, with a problem body", async () => {
    const response = await request("/api/v1/me");

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    expect(await response.json()).toEqual({
      type: `${APP_ORIGIN}/api/actions.md#unauthenticated`,
      status: 401,
      code: "unauthenticated",
      errors: null,
      traceId: response.headers.get("x-request-id"),
    });
  });

  it.each([
    ["issued for another service", "other-api"],
    ["that is an ID token (its audience is the client)", PROVIDER.clientId],
    ["for this client even when it also names the API", [PROVIDER.audience, PROVIDER.clientId]],
  ])("rejects a token %s", async (_name, audience) => {
    const response = await request("/api/v1/me", bearer(await token("ana", { audience })));

    expect(response.status).toBe(401);
  });

  it("keeps health public", async () => {
    expect((await request("/api/health/live")).status).toBe(200);
  });

  it("says which commit runs, to a deploy kit too", async () => {
    const response = await request("/version.json");

    expect(await response.json()).toEqual({ sha: "test" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("says which version is ready", async () => {
    const response = await request("/api/health/ready");

    expect(await response.json()).toEqual({ status: "ready", version: "test" });
  });
});

const VITAL = {
  name: "LCP",
  value: 1_200,
  rating: "good",
  navigationType: "navigate",
  route: "/signin",
};

const sendEvent = (body: string, contentType = "application/json") =>
  request("/api/events", { method: "POST", headers: { "content-type": contentType }, body });

describe("JSON bodies", () => {
  it("accepts a valid body", async () => {
    expect((await sendEvent(JSON.stringify(VITAL))).status).toBe(204);
  });

  it("names an unknown field in a 422, so a caller cannot set what we do not read", async () => {
    const response = await sendEvent(JSON.stringify({ ...VITAL, userId: "raj" }));

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "invalid-input",
      errors: [{ field: "userId", code: "unexpected" }],
    });
  });

  it.each([
    ["route", "/invite/secret-token-123"],
    ["navigationType", "ana@example.com"],
  ])("refuses a free-text %s, because it would go to the log", async (field, value) => {
    const response = await sendEvent(JSON.stringify({ ...VITAL, [field]: value }));

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ errors: [{ field, code: "invalid" }] });
  });

  it.each([
    [{ name: "page_viewed", page: "/" }, 204],
    [{ name: "page_viewed", page: "/_app/home" }, 204],
    [{ name: "page_viewed", page: "/r/secret-id" }, 422],
    [{ name: "ana@example.com", page: "/" }, 422],
  ])("takes only the events and pages that the app names: %j", async (event, status) => {
    const response = await request("/api/events/named", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
    });

    expect(response.status).toBe(status);
  });

  it("answers 400 for a body that is not JSON and 415 for another media type", async () => {
    const malformed = await sendEvent("{");
    const wrongType = await sendEvent("{}", "text/plain");

    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: "malformed-json" });
    expect(wrongType.status).toBe(415);
    expect(await wrongType.json()).toMatchObject({ code: "unsupported-media-type" });
  });
});

describe("query strings", () => {
  const app = new Hono<AppEnv>()
    .use(wideEvent())
    .get("/list", validQuery(Schema.Struct({ limit: Schema.FiniteFromString })), (c) =>
      c.json(c.req.valid("query"), 200),
    );

  it("decodes a single value", async () => {
    const response = await app.request("/list?limit=5", {}, testEnv());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ limit: 5 });
  });

  it("rejects a repeated key with a 422, so no layer reads a different value", async () => {
    const response = await app.request("/list?limit=1&limit=999", {}, testEnv());

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ errors: [{ field: "limit" }] });
  });
});

describe("rate limits", () => {
  it("counts requests with bad credentials against the IP limit", async () => {
    const response = await request("/api/v1/me", bearer("not-a-token"), { IP_LIMITER: deny });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
  });

  it("limits named events", async () => {
    const init = { method: "POST", body: "{}" };

    expect((await request("/api/events/named", init, { API_LIMITER: deny })).status).toBe(429);
  });

  it("limits sign-in starts per IP", async () => {
    expect((await request("/auth/login", {}, { AUTH_LIMITER: deny })).status).toBe(429);
  });

  it("counts all callers with no known address together, and does not let them through", async () => {
    const seen = new Set<string>();

    const oncePerKey: RateLimiter = {
      limit: ({ key }) => Promise.resolve({ success: seen.size < seen.add(key).size }),
    };

    const answers = [
      await request("/api/v1/me", {}, { IP_LIMITER: oncePerKey }),
      await request("/api/v1/me", {}, { IP_LIMITER: oncePerKey }),
    ];

    expect(answers.map(({ status }) => status)).toEqual([401, 429]);
  });

  it.each([
    ["one IPv6 network", "2001:db8:1:2::1", "2001:DB8:1:2:ffff::9", 429],
    ["one IPv6 network with zeros left out", "2001:db8::1", "2001:db8:0:0:5:6:7:8", 429],
    ["two IPv6 networks", "2001:db8:1:2::1", "2001:db8:1:3::1", 401],
    ["two IPv4 addresses", "192.0.2.1", "192.0.2.2", 401],
    ["two IPv4 addresses written as IPv6", "::ffff:192.0.2.1", "::ffff:192.0.2.2", 401],
    ["one IPv4 address in both forms", "::ffff:192.0.2.1", "192.0.2.1", 429],
    ["two texts that are no address", "]@a#[", "]@b#[", 401],
  ])("counts %s together or apart: %s and %s", async (_name, first, second, status) => {
    const seen = new Set<string>();

    const oncePerKey: RateLimiter = {
      limit: ({ key }) => Promise.resolve({ success: seen.size < seen.add(key).size }),
    };

    const from = async (address: string) =>
      (
        await request(
          "/api/v1/me",
          { headers: { "x-test-address": address } },
          { IP_LIMITER: oncePerKey },
        )
      ).status;

    expect([await from(first), await from(second)]).toEqual([401, status]);
  });
});
