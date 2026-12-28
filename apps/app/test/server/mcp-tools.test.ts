import { Hono } from "hono";
import { expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { publicArea } from "../../src/server/app/areas.ts";
import { serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { type ListedAction, manifestOf } from "../../src/server/app/manifest.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { boardsApp, createBoards } from "../support/boards.ts";
import { jsonOf } from "../support/http.ts";
import { ERAS, mcpTo, type Era } from "../support/mcp.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";
import { newShop } from "../support/shop.ts";

interface Listed {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ListedAction["input"];
  readonly outputSchema?: ListedAction["output"];
  readonly annotations: object;
}

const listOf = async (app: Hono<AppEnv>, era?: Era) => {
  const { post } = mcpTo(requestsTo(app, testApp().idp).send);
  const response = await post("tools/list", {}, era === undefined ? {} : { era });
  const { result } = await jsonOf<{ result: { tools: ReadonlyArray<Listed> } }>(response);

  return result.tools;
};

const boards = () => boardsApp(testApp().dependencies).app;

const toolsOf = async (app: Hono<AppEnv>) =>
  new Map((await listOf(app)).map((tool) => [tool.name, tool]));

it.each(ERAS)(
  "has one tool for each action of the app, in one order, for a client of %s",
  async (era) => {
    const app = createApp(testApp().dependencies);
    const { actions } = manifestOf(app);
    const tools = await listOf(app, era);

    expect(tools.map(({ name }) => name)).toEqual(actions.map(({ name }) => name));
    expect(tools.length).toBeGreaterThan(8);
    // The client of 2025 gets each schema as it is, and not inside of another one.
    expect(tools).toEqual(await listOf(app));
  },
);

it("lists only what the app serves, also with sign-in off", async () => {
  const { ready } = createBoards();
  const off = { ...testApp().dependencies, signIn: null };

  const api = new Hono<AppEnv>().route(
    "/public",
    publicArea(null).post(
      "/results",
      serveJson(ready.makeResult, { respond: (c, made) => c.json(made, 201) }),
    ),
  );

  expect((await listOf(createShell(off, api))).map(({ name }) => name)).toEqual(["make_result"]);
});

it("shows the input as the gate takes it, and adds the tenant and the key", async () => {
  const app = boards();
  const tools = await toolsOf(app);
  const { actions } = manifestOf(app);

  const added = actions.map(({ name, input }) => {
    const inputSchema: ListedAction["input"] = tools.get(name)?.inputSchema ?? {};
    const own = Object.keys(input.properties ?? {});

    expect(inputSchema.properties).toMatchObject(input.properties ?? {});
    expect(inputSchema.$defs).toEqual(input.$defs);
    expect(inputSchema.additionalProperties).toBe(input.additionalProperties);

    return [
      name,
      Object.keys(inputSchema.properties ?? {}).filter((field) => !own.includes(field)),
      (inputSchema.required ?? []).filter((field) => !own.includes(field)),
    ];
  });

  expect(added).toEqual([
    ["delete_board", ["tenantId", "idempotencyKey"], ["tenantId"]],
    ["label_result", ["idempotencyKey"], []],
    ["list_boards", [], []],
    ["make_result", ["idempotencyKey"], ["idempotencyKey"]],
    ["open_board", [], []],
    ["read_result", [], []],
    ["rename_board", ["tenantId", "idempotencyKey"], ["tenantId"]],
  ]);
  // Whoever has the key of a public action gets its answer, so only a random UUID will do.
  expect(tools.get("make_result")?.inputSchema.properties?.["idempotencyKey"]?.pattern).toContain(
    "[47]",
  );
});

it("says which tools only read, which ones may run again, and which one needs a person", async () => {
  const tools = await toolsOf(boards());
  const hintsOf = (name: string) => tools.get(name)?.annotations;

  expect(hintsOf("list_boards")).toEqual({ readOnlyHint: true });
  expect(hintsOf("make_result")).toEqual({ idempotentHint: true });
  expect(hintsOf("rename_board")).toEqual({});
  expect(tools.get("delete_board")?.description).toBe(
    "Delete the board. Needs a person in the app.",
  );
});

it("shows the output only when it is an object, and both answers of a tool with a price", async () => {
  expect((await toolsOf(boards())).get("delete_board")).not.toHaveProperty("outputSchema");

  const priced = (await toolsOf(newShop().app)).get("buy_result");

  expect(priced?.description).toContain("Costs 1200 usd");
  expect(priced?.outputSchema?.type).toBe("object");
  expect(priced?.outputSchema?.oneOf?.map(({ required }) => required)).toEqual([
    ["id", "receipt"],
    ["status", "code", "payment"],
  ]);
});
