// The browser's contract with the server: the typed Hono client against the real app.
// Each test checks the runtime answer and, with expectTypeOf, the type the client sees.
// If a route changes its input or output, these tests stop compiling.
import { hc } from "hono/client";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import { type AppType, createApp } from "../../src/server/app/app.ts";
import type { ProblemBody } from "../../src/server/app/problem.ts";
import { assertStatus } from "../support/http.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

const clientFor = (user: string) => {
  const app = createApp(testDependencies());

  return hc<AppType>("http://localhost/api", {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input, init, testEnv()),
    headers: async () => ({ authorization: `Bearer ${await signToken(user)}` }),
  });
};

describe("typed client", () => {
  it("reads who is signed in, with a typed body", async () => {
    const response = await clientFor("ana").v1.me.$get();

    assertStatus(response, 200);

    const me = await response.json();

    expectTypeOf(me).toEqualTypeOf<{ userId: string }>();
    expect(me).toEqual({ userId: "ana" });
  });

  it("types an error status with the problem body", async () => {
    const response = await clientFor("ana").events.$post({
      json: { name: "LCP", value: -1, rating: "good", navigationType: "navigate", route: "/" },
    });

    assertStatus(response, 422);

    const body = await response.json();

    expectTypeOf(body).toEqualTypeOf<ProblemBody>();
    expect(body.errors?.[0]?.field).toBe("value");
  });
});
