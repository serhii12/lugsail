// The wide event: one log line per request, with the pattern of the route that matched.
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const eventOf = async (path: string, init: RequestInit = {}) => {
  const lines: string[] = [];

  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });

  await createApp(testDependencies()).request(path, init, testEnv());
  expect(lines).toHaveLength(1);

  return JSON.parse(lines[0] ?? "");
};

describe("the route field of the wide event", () => {
  it("is the pattern of the matched route", async () => {
    const event = await eventOf("/api/v1/me", {
      headers: { authorization: `Bearer ${await signToken("ana")}` },
    });

    expect(event).toMatchObject({ route: "/api/v1/me", status: 200 });
  });

  it("is the route that was asked for when a middleware refuses the request", async () => {
    expect(await eventOf("/api/v1/me")).toMatchObject({ route: "/api/v1/me", status: 401 });
  });

  it("is null when only middleware matched, never a middleware pattern", async () => {
    expect(await eventOf("/nothing-here")).toMatchObject({ route: null, status: 404 });
  });

  it("has the event and the page of a report, each in its own field", async () => {
    const event = await eventOf("/api/events/named", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "app_opened", page: "/_app/home" }),
    });

    expect(event).toMatchObject({ event_name: "app_opened", event_page: "/_app/home" });
  });

  it("never carries the raw path, which can hold a token or an email", async () => {
    const event = await eventOf("/api/reset/secret-token-123?email=ana@example.com");

    expect(JSON.stringify(event)).not.toMatch(/secret-token-123|ana@example\.com/u);
  });
});
