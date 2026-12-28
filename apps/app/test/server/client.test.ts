import { Schema } from "effect";
import { hc } from "hono/client";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
// The browser's contract with the server: the typed Hono client against the real app.
// Each test checks the runtime answer and, with expectTypeOf, the type the client sees.
// If a route changes its input or output, these tests stop compiling.
import type { Metric } from "web-vitals";

import { call, createApi } from "../../src/client/api.ts";
import type { FileRouteTypes } from "../../src/client/routeTree.gen.ts";
import { type AppType, createApp } from "../../src/server/app/app.ts";
import type { ProblemBody } from "../../src/server/app/problem.ts";
import type { CLIENT_ROUTES } from "../../src/server/app/routes/client-routes.ts";
import { UserId } from "../../src/server/foundation/ids.ts";
import { assertStatus } from "../support/http.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

const clientFor = (user: string, app = createApp(testDependencies())) =>
  hc<AppType>("http://localhost/api", {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input, init, testEnv()),
    headers: async () => ({ authorization: `Bearer ${await signToken(user)}` }),
  });

describe("typed client", () => {
  it("reads who is signed in, with a typed body", async () => {
    const app = createApp(testDependencies());

    const whoIs = async (user: string) => {
      const response = await clientFor(user, app).v1.me.$get();

      assertStatus(response, 200);

      return response.json();
    };

    const ana = await whoIs("ana");
    const raj = await whoIs("raj");

    expectTypeOf(ana).toEqualTypeOf<{
      userId: string;
      agent: { clientId: string | null; may: "nothing" | "read" | "write" } | null;
    }>();
    expect([ana, raj].map(({ userId }) => Schema.is(UserId)(userId))).toEqual([true, true]);
    expect(raj).not.toEqual(ana);
    expect([await whoIs("ana"), await whoIs("raj")]).toEqual([ana, raj]);
  });

  it("asks for the page of a list as text, and knows what is on it", async () => {
    const { tenants } = clientFor("ana").v1;
    const response = await tenants.$get({ query: { limit: "2" } });

    assertStatus(response, 200);

    const page = await response.json();

    expectTypeOf(page.next).toEqualTypeOf<string | null>();
    expect(page).toMatchObject({ tenants: [{ name: null, role: "owner" }], next: null });

    // @ts-expect-error The list has no filter by name.
    await tenants.$get({ query: { name: "Acme" } });
  });

  it("types an error status with the problem body", async () => {
    const response = await clientFor("ana").events.$post({
      json: {
        name: "LCP",
        value: -1,
        rating: "good",
        navigationType: "navigate",
        route: "/signin",
      },
    });

    assertStatus(response, 422);

    const body = await response.json();

    expectTypeOf(body).toEqualTypeOf<ProblemBody>();
    expect(body.errors).toEqual([
      { field: "value", code: "out-of-range", params: { min: 0, max: 600_000 } },
    ]);
  });

  it.each([
    ["seconds", { "retry-after": "18" }, 18],
    ["a date, as a proxy may", { "retry-after": "Sat, 26 Dec 2026 10:00:00 GMT" }, undefined],
    ["nothing", {}, undefined],
  ])("says how long to wait when the answer gives %s", async (_case, headers, seconds) => {
    const api = createApi("http://localhost/api", () =>
      Promise.resolve(new Response(null, { status: 409, headers })),
    );

    await expect(call(api.v1.me.$get())).rejects.toMatchObject({
      status: 409,
      retryAfterSeconds: seconds,
    });
  });

  it("may report every client route and navigation type, and nothing else", () => {
    type Vital = Parameters<ReturnType<typeof clientFor>["events"]["$post"]>[0]["json"];

    expectTypeOf<(typeof CLIENT_ROUTES)[number]>().toEqualTypeOf<FileRouteTypes["id"]>();
    expectTypeOf<Vital["navigationType"]>().toEqualTypeOf<Metric["navigationType"]>();
  });
});
