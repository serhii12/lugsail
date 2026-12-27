import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { type ListedAction, manifestOf } from "../../src/server/app/manifest.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { boardsApp, createBoards } from "../support/boards.ts";
import { testDependencies } from "../support/server.ts";

const respond = (c: { body: (body: null, status: 204) => Response }) => c.body(null, 204);

// The boards of the fixture, with a change to the routes made before the join.
const joinOf = (
  change: (api: Hono<AppEnv>, ready: ReturnType<typeof createBoards>["ready"]) => void,
) => {
  const { ready, routes } = createBoards();
  const api = new Hono<AppEnv>();

  api.route("/", routes(testDependencies()));
  change(api, ready);

  return manifestOf(new Hono<AppEnv>().route("/api", api));
};

const listed = (name: string): ListedAction => {
  const found = manifestOf(boardsApp(testDependencies()).app).actions.find(
    (entry) => entry.name === name,
  );

  if (found === undefined) {
    throw new Error(`No action ${name}`);
  }

  return found;
};

describe("the join of the fixture", () => {
  it("lists each action once, with the place of every input field", () => {
    const { actions, plain } = manifestOf(boardsApp(testDependencies()).app);

    expect(actions.map(({ name }) => name)).toEqual([
      "delete_board",
      "label_result",
      "list_boards",
      "make_result",
      "open_board",
      "read_result",
      "rename_board",
    ]);
    expect(plain).toEqual(["GET /api/actions.md", "GET /api/openapi.json", "GET /api/v1/me"]);

    expect(Object.fromEntries(actions.map(({ name, route }) => [name, route]))).toEqual({
      delete_board: {
        method: "POST",
        path: "/api/v1/tenants/{tenantId}/board/delete",
        fields: {},
        body: true,
      },
      label_result: {
        method: "POST",
        path: "/api/public/result/label",
        fields: { id: { in: "query" }, text: { in: "body" } },
        body: true,
      },
      list_boards: { method: "GET", path: "/api/v1/boards", fields: {}, body: false },
      make_result: {
        method: "POST",
        path: "/api/public/results",
        fields: { text: { in: "body" } },
        body: true,
      },
      open_board: {
        method: "GET",
        path: "/api/v1/boards/{board}",
        fields: { id: { in: "path", name: "board" } },
        body: false,
      },
      read_result: {
        method: "GET",
        path: "/api/public/result",
        fields: { id: { in: "query" } },
        body: false,
      },
      rename_board: {
        method: "PUT",
        path: "/api/v1/tenants/{tenantId}/board",
        fields: { name: { in: "body" } },
        body: true,
      },
    });
  });

  it("gives each refusal its status, and the gate's codes too", () => {
    expect(listed("rename_board").refuses).toEqual(
      expect.arrayContaining([
        { code: "name-taken", status: 409 },
        { code: "not-found", status: 404 },
        { code: "forbidden", status: 403 },
        { code: "invalid-input", status: 422 },
      ]),
    );
    expect(listed("make_result").refuses).toContainEqual({
      code: "bot-check-failed",
      status: 403,
    });
  });
});

describe("a join that does not hold", () => {
  it.each<
    [string, (api: Hono<AppEnv>, ready: ReturnType<typeof createBoards>["ready"]) => void, string]
  >([
    [
      "an action on a second path",
      (api, ready) =>
        api.put("/tenants/:tenantId/second", serveJson(ready.renameBoard, { respond })),
      "rename_board has 2 routes",
    ],
    [
      "a path with a name that no field uses",
      (api, ready) => api.get("/boards/:boardId", serve(ready.listBoards, { respond })),
      "does not use :boardId",
    ],
    [
      "a GET that reads a body",
      (api, ready) => api.get("/boards", serveJson(ready.renameBoard, { respond })),
      "a GET reads no body",
    ],
    [
      "a path slot whose name the address lacks",
      (api, ready) =>
        api.get("/boards/:board/more", serve(ready.openBoard, { path: { id: "id" }, respond })),
      "has no :id",
    ],
    [
      "a handler for every method",
      (api) => api.all("/boards/everything", (c) => c.body(null, 204)),
      "answers every method",
    ],
    [
      "a handler that answers before the action",
      (api, ready) =>
        api.post(
          "/boards/delete",
          (c) => c.body(null, 204),
          serveJson(ready.deleteBoard, { respond }),
        ),
      "POST /api/boards/delete has 2 handlers",
    ],
  ])("is refused: %s", (_case, change, message) => {
    expect(() => joinOf(change)).toThrow(message);
  });

  it("stops the start-up of the app, with the route named", () => {
    const { ready, routes } = createBoards();
    const api = new Hono<AppEnv>();

    api.route("/", routes(testDependencies()));
    api.put("/tenants/:tenantId/second", serveJson(ready.renameBoard, { respond }));

    expect(() => createShell(testDependencies(), api)).toThrow("rename_board has 2 routes");
  });

  it("refuses a tenant in the body, because the address gives it", () => {
    const tag = action({
      name: "tag_tenant_body",
      does: "Tag the tenant.",
      allowed: ["owner"],
      input: Schema.Struct({ tenantId: Schema.String.check(Schema.isMaxLength(40)) }),
      output: Schema.Null,
      refuses: [],
    });

    const tagged = implement({ tag }, { tag: () => Effect.succeed(null) });

    expect(() =>
      joinOf((api) => api.put("/tenants/:tenantId/tag", serveJson(tagged.tag, { respond }))),
    ).toThrow("tenantId is the tenant of the address");
  });
});
