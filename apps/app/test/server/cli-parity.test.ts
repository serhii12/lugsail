import { hc } from "hono/client";
import { describe, expect, it } from "vite-plus/test";

import { runCli } from "../../scripts/cli.ts";
import { type AppType, createApp } from "../../src/server/app/app.ts";
import type { Rows } from "../../src/server/business/tenants/internal/stores/memory.ts";
import { ioFor, sending } from "../support/cli.ts";
import { assertStatus } from "../support/http.ts";
import { memoryServices, signToken, testDependencies, testEnv } from "../support/server.ts";

// One app, called as an agent does, from /api/openapi.json alone, and as the page does.
const openBoth = async () => {
  const rows: Rows = { tenants: new Map(), members: new Map(), events: [] };
  const services = memoryServices(undefined, undefined, rows);
  const app = createApp({ ...testDependencies(), services });
  const token = await signToken("ana");

  const agent = async (
    name: string,
    input: Readonly<Record<string, string | number>>,
    key = "",
  ) => {
    const args = ["call", name, ...(key === "" ? [] : ["--key"])];
    const env = { API_TOKEN: token, API_IDEMPOTENCY_KEY: key };
    const stdin = JSON.stringify(input);

    const { exitCode, stdout, stderr } = await runCli(
      await ioFor(args, { stdin, env, fetch: sending([], app) }),
    );

    return { exitCode, answer: JSON.parse(exitCode === 0 ? stdout : stderr) };
  };

  const page = hc<AppType>("http://localhost/api", {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input, init, testEnv()),
    headers: { authorization: `Bearer ${token}` },
  }).v1.tenants;

  const create = async (name: string, key: string) => {
    const response = await page.$post({ json: { name } }, { headers: { "idempotency-key": key } });

    assertStatus(response, 201);

    return response.json();
  };

  return { rows, agent, page, create };
};

describe("an agent with the document alone and the typed client", () => {
  it("read the same page of a list", async () => {
    const { agent, page, create } = await openBoth();
    const first = await create("One", crypto.randomUUID());

    await create("Two", crypto.randomUUID());

    const all = await page.$get({ query: {} });

    assertStatus(all, 200);

    const { tenants } = await all.json();
    const after = tenants[0]?.id ?? "";
    const response = await page.$get({ query: { after, limit: "1" } });

    assertStatus(response, 200);

    const { answer } = await agent("list_tenants", { after, limit: 1 });

    expect(tenants.map(({ id }) => id)).toContain(first.id);
    expect(answer).toEqual(await response.json());
    expect(answer.tenants).toEqual([tenants[1]]);
  });

  it("change the same thing, with one value in the path and others in the body", async () => {
    const { agent, page, create } = await openBoth();

    const [one, two] = [
      await create("Team", crypto.randomUUID()),
      await create("Team", crypto.randomUUID()),
    ];

    const change = { name: "New", version: 1 };
    const { exitCode, answer } = await agent("rename_tenant", { tenantId: one.id, ...change });
    const param = { tenantId: two.id };
    const response = await page[":tenantId"].$patch({ param, json: change });

    assertStatus(response, 200);
    expect(exitCode).toBe(0);
    expect(answer).toEqual({ ...(await response.json()), id: one.id });
    expect(answer).toMatchObject({ name: "New", version: 2 });
  });

  it("get the same refusal", async () => {
    const { agent, page, create } = await openBoth();
    const { id: tenantId } = await create("Team", crypto.randomUUID());
    const change = { name: "New", version: 9 };
    const { exitCode, answer } = await agent("rename_tenant", { tenantId, ...change });
    const response = await page[":tenantId"].$patch({ param: { tenantId }, json: change });

    assertStatus(response, 409);

    // Each request has a trace of its own.
    expect(exitCode).toBe(1);
    expect({ ...answer, traceId: "" }).toEqual({ ...(await response.json()), traceId: "" });
    expect(answer.code).toBe("version-conflict");
  });

  it.each(["agent", "page"])(
    "make one thing with one key, and one line in the audit log: %s first",
    async (first) => {
      const { rows, agent, create } = await openBoth();
      const key = crypto.randomUUID();
      const byAgent = async () => (await agent("create_tenant", { name: "Team" }, key)).answer;
      const byPage = () => create("Team", key);
      const [one, two] = first === "agent" ? [byAgent, byPage] : [byPage, byAgent];
      const made = await one();

      expect(await two()).toEqual(made);
      expect([...rows.tenants.keys()]).toEqual([made.id]);
      expect(rows.events.map(({ name, key: saved }) => [name, saved])).toEqual([
        ["tenant.created", key],
      ]);
    },
  );
});
