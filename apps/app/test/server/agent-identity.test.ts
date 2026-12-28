import type { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { setup } from "../support/boards-client.ts";
import { CLIENT } from "../support/idp.ts";
import { captureEvents } from "../support/logs.ts";
import { signToken } from "../support/server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const { send } = setup();

const NO_CLIENT = { client_id: undefined };

const bearer = async (claims: Readonly<Record<string, Schema.Json | undefined>>, user = "ana") => ({
  authorization: `Bearer ${await signToken(user, { claims })}`,
});

const whoIs = async (claims: Parameters<typeof bearer>[0]) => {
  const response = await send("/api/v1/me", { headers: await bearer(claims) });

  return response.json();
};

const HTTPS_CLIENT = "https://harbor.example/agents/one.json?v=1";

describe("the client of a token", () => {
  it.each(["client_id", "azp", "appid", "cid"])("comes from %s", async (claim) => {
    expect(await whoIs({ ...NO_CLIENT, [claim]: HTTPS_CLIENT })).toMatchObject({
      agent: { clientId: HTTPS_CLIENT, may: "write" },
    });
  });

  it("is one, also when two claims name it", async () => {
    expect(await whoIs({ azp: CLIENT, cid: CLIENT })).toMatchObject({
      agent: { clientId: CLIENT },
    });
  });

  it("may be missing, and the token is still software", async () => {
    expect(await whoIs(NO_CLIENT)).toMatchObject({ agent: { clientId: null, may: "write" } });

    const made = await send("/api/public/results", {
      method: "POST",
      json: { text: "hello" },
      headers: { ...(await bearer(NO_CLIENT)), "idempotency-key": crypto.randomUUID() },
    });

    expect(made.status).toBe(201);
  });

  it.each([
    ["two that differ", { azp: "quay-cli" }],
    ["two that differ in the last claims", { ...NO_CLIENT, appid: "a", cid: "b" }],
    ["two that differ only in upper case", { azp: CLIENT.toUpperCase() }],
    ["a number", { client_id: 7 }],
    ["null", { client_id: null }],
    ["a list", { client_id: [CLIENT] }],
    ["an empty text", { client_id: "" }],
    ["a space", { client_id: "harbor cli" }],
    ["another alphabet", { client_id: "häfen" }],
    ["600 characters", { client_id: "a".repeat(600) }],
    ["513 characters, next to a good one", { azp: "a".repeat(513) }],
  ])("is refused when it is %s, before the app makes a user", async (_case, claims) => {
    const events = captureEvents();
    const response = await send("/api/v1/me", { headers: await bearer(claims, "person|new") });

    expect(response.status).toBe(401);
    expect(events.last()).toMatchObject({ auth_error: "claims" });
    // The first thing that the search for a user leaves in the log.
    expect(events.last()).not.toHaveProperty("auth_provider");
  });

  it("may have 512 characters", async () => {
    const longest = "a".repeat(512);

    expect(await whoIs({ client_id: longest })).toMatchObject({ agent: { clientId: longest } });
  });

  it("never comes from a header of the request", async () => {
    const headers = { ...(await bearer(NO_CLIENT)), "x-client-id": CLIENT, client_id: CLIENT };

    expect(await (await send("/api/v1/me", { headers })).json()).toMatchObject({
      agent: { clientId: null },
    });
  });
});
