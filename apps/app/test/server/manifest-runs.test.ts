import { Effect, Schema } from "effect";
import { type Handler, Hono } from "hono";
import { expect, it } from "vite-plus/test";

import { signedInArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { manifestOf } from "../../src/server/app/manifest.ts";
import { type FindRole, membership } from "../../src/server/app/middleware/membership.ts";
import { pagesAt } from "../../src/server/app/pages.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { boardsApp, createBoards } from "../support/boards.ts";
import { testDependencies } from "../support/server.ts";

const { signIn } = testDependencies();
const respond = (c: { body: (body: null, status: 204) => Response }) => c.body(null, 204);

const findOne: FindRole = () => Effect.succeed("owner");
const findOther: FindRole = () => Effect.succeed("admin");

const joinAt = (method: "DELETE" | "GET" | "POST", handler: Handler) => () =>
  manifestOf(new Hono<AppEnv>().route("/api/calls", signedInArea(signIn).on(method, "/", handler)));

it("has each action of the contract, ready to run, and says which ones a GET serves", () => {
  const { app, ready } = boardsApp(testDependencies());
  const { actions, runs } = manifestOf(app);

  expect([...runs.keys()].toSorted()).toEqual(actions.map(({ name }) => name));

  for (const one of Object.values(ready)) {
    expect(runs.get(one.action.name)?.ready).toBe(one);
  }

  expect([...runs].flatMap(([name, { readOnly }]) => (readOnly ? [name] : [])).toSorted()).toEqual([
    "list_boards",
    "open_board",
    "read_result",
  ]);
});

it("keeps the fields that the address gives", () => {
  const { runs } = manifestOf(boardsApp(testDependencies()).app);

  expect(runs.get("open_board")?.path).toEqual(new Map([["id", "board"]]));
  expect(runs.get("label_result")?.query).toEqual({ id: String });
});

it("finds the role as the route of the action does, and only for an action that asks for one", () => {
  const { ready } = createBoards();

  const api = signedInArea(signIn)
    .use("/one/:tenantId/*", membership(findOne))
    .use("/other/:tenantId/*", membership(findOther))
    .put("/one/:tenantId/board", serveJson(ready.renameBoard, { respond }))
    .post("/other/:tenantId/board", serveJson(ready.deleteBoard, { respond }))
    .get("/one/:tenantId/open", serve(ready.openBoard, { path: { id: "tenantId" }, respond }));

  const { runs } = manifestOf(new Hono<AppEnv>().route("/api", api));

  expect(runs.get("rename_board")?.findRole).toBe(findOne);
  expect(runs.get("delete_board")?.findRole).toBe(findOther);
  expect(runs.get("open_board")?.findRole).toBeNull();
});

it("leaves out an action that only a page runs", () => {
  const { ready } = createBoards();
  const page = pagesAt("/r").get("/", serve(ready.readResult, { query: { id: String }, respond }));
  const { pages, runs } = manifestOf(createShell(testDependencies(), new Hono<AppEnv>(), page));

  expect(pages).toHaveLength(1);
  expect(runs.size).toBe(0);
});

it("lets no input take the name of the key, but for a GET, which has no key", () => {
  const Key = Schema.String.check(Schema.isMaxLength(40));

  const { find } = implement(
    {
      find: action({
        name: "find_call",
        does: "Find a call by its key.",
        allowed: "signed-in",
        input: Schema.Struct({ idempotencyKey: Key }),
        output: Schema.Null,
        refuses: [],
      }),
    },
    { find: () => Effect.succeed(null) },
  );

  const inQuery = serve(find, { query: { idempotencyKey: String }, respond });

  expect(joinAt("POST", serveJson(find, { respond }))).toThrow(
    "POST /api/calls: idempotencyKey is what a door calls the key of the call",
  );
  expect(joinAt("DELETE", inQuery)).toThrow("DELETE /api/calls: idempotencyKey");
  expect(joinAt("GET", inQuery)).not.toThrow();
});
