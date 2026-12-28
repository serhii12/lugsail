import { expect, it } from "vite-plus/test";

import type { RateLimiter } from "../../hosting/host.ts";
import { setup } from "../support/boards-client.ts";
import { mcpTo, tokenFor } from "../support/mcp.ts";
import { APP_ORIGIN, signToken, testEnv } from "../support/server.ts";

const MOST = 2;

// Counts like the one of a host, and keeps the keys that it was given.
const limiterOf = () => {
  const counts = new Map<string, number>();

  const limiter: RateLimiter = {
    limit: ({ key }) => {
      const count = (counts.get(key) ?? 0) + 1;

      counts.set(key, count);

      return Promise.resolve({ success: count <= MOST });
    },
  };

  return { limiter, keys: () => [...counts.keys()] };
};

const { send, signedIn, idOf } = setup();

// A new token each time, as an agent gets one every few minutes.
const tokenOf = async (client: string | undefined, user = "ana") => ({
  authorization: `Bearer ${await signToken(user, { claims: { client_id: client, jti: crypto.randomUUID() } })}`,
});

const HASH = /^agent:[\da-f-]{36}:[\da-f]{32}$/u;

it("counts each client of a user apart, and none on the bucket of the person", async () => {
  const { limiter, keys } = limiterOf();
  const person = await signedIn("ana", "session");
  const ana = await idOf("ana");

  const ask = async (headers: Readonly<Record<string, string>>) =>
    (await send("/api/v1/me", { headers, env: { API_LIMITER: limiter } })).status;

  const busy = "https://agents.example/busy.json";

  expect(await ask(await tokenOf(busy))).toBe(200);
  expect(await ask(await tokenOf(busy))).toBe(200);
  expect(await ask(await tokenOf(busy))).toBe(429);

  expect(await ask(person)).toBe(200);
  expect(await ask(await tokenOf("quiet"))).toBe(200);
  expect(await ask(await tokenOf(undefined))).toBe(200);
  expect(await ask(await tokenOf(busy, "raj"))).toBe(200);

  expect(keys()).toEqual([
    expect.stringMatching(HASH),
    `api:${ana}`,
    expect.stringMatching(HASH),
    `agent:${ana}`,
    expect.stringMatching(HASH),
  ]);
});

it("keeps the counts before anyone is known by address, each with its own name", async () => {
  const [address, api, auth] = [limiterOf(), limiterOf(), limiterOf()];

  const env = {
    ...testEnv(),
    IP_LIMITER: address.limiter,
    API_LIMITER: api.limiter,
    AUTH_LIMITER: auth.limiter,
  };

  const headers = { ...(await tokenOf("quiet")), "x-test-address": "192.0.2.7" };

  await send("/api/v1/me", { headers, env });
  await send(`/api/public/result?id=${"a".repeat(43)}`, { headers, env });
  await send("/auth/login", { headers, env });
  await send("/auth/logout", {
    method: "POST",
    headers: { ...headers, "sec-fetch-site": "same-origin" },
    env,
  });

  expect(address.keys()).toEqual(["ip:192.0.2.7"]);
  expect(api.keys()).toEqual([expect.stringMatching(HASH), "public:192.0.2.7"]);
  expect(auth.keys()).toEqual(["auth:192.0.2.7", "sign-out:192.0.2.7"]);
});

it("counts a call to a tool with the calls to the API, for each client", async () => {
  const api = limiterOf();
  const env = { API_LIMITER: api.limiter };
  const { call } = mcpTo(send);

  const askTool = async (headers: Readonly<Record<string, string>>) =>
    (await call("list_boards", {}, { headers, env })).status;

  const busy = await tokenFor("ana", APP_ORIGIN, { client_id: "busy" });
  const quiet = await tokenFor("ana", APP_ORIGIN, { client_id: "quiet" });

  expect(await askTool(busy)).toBe(200);
  expect((await send("/api/v1/me", { headers: await tokenOf("busy"), env })).status).toBe(200);
  expect(await askTool(busy)).toBe(429);
  expect((await send("/api/v1/me", { headers: await tokenOf("busy"), env })).status).toBe(429);

  expect(await askTool(quiet)).toBe(200);
  await call("read_result", { id: "a".repeat(43) }, { env });
  expect(api.keys()).toEqual([
    expect.stringMatching(HASH),
    expect.stringMatching(HASH),
    "public:anonymous",
  ]);
});

it("counts each message to the MCP door by address, before it reads the token", async () => {
  const address = limiterOf();
  const { post } = mcpTo(send);

  const askWithBadToken = async () => {
    const headers = { authorization: "Bearer bad", "x-test-address": "192.0.2.7" };

    return (await post("tools/list", {}, { headers, env: { IP_LIMITER: address.limiter } })).status;
  };

  expect([await askWithBadToken(), await askWithBadToken(), await askWithBadToken()]).toEqual([
    401, 401, 429,
  ]);
  // The same count as for the API.
  expect(address.keys()).toEqual(["ip:192.0.2.7"]);
});
