import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { publicArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { type ListedAction, manifestOf } from "../../src/server/app/manifest.ts";
import { middleware } from "../../src/server/app/middleware/known.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { boardsApp, createBoards } from "../support/boards.ts";
import { testDependencies } from "../support/server.ts";

const Text = Schema.String.check(Schema.isMaxLength(9));
const nothing = () => Effect.succeed(null);

const pairs = implement(
  {
    joinPair: action({
      name: "join_pair",
      does: "Join two names.",
      allowed: "signed-in",
      input: Schema.Struct({ left: Text, right: Text }),
      output: Schema.Null,
      refuses: [],
    }),
    markTenant: action({
      name: "mark_tenant",
      does: "Mark the tenant.",
      allowed: ["owner"],
      input: Schema.Struct({ label: Text }),
      output: Schema.Null,
      refuses: [],
    }),
    sortNotes: action({
      name: "sort_notes",
      does: "Sort the notes.",
      allowed: "anyone",
      input: Schema.Struct({
        order: Schema.Literals(["new", "old"]),
        by: Schema.optionalKey(Schema.Literals(["name", "size"]).annotate({ identifier: "By" })),
        page: Schema.optionalKey(Schema.Int),
      }),
      output: Schema.Null,
      refuses: [],
    }),
  },
  { joinPair: nothing, markTenant: nothing, sortNotes: nothing },
);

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
    expect(plain).toEqual([
      "GET /api/actions.md",
      "GET /api/openapi.json",
      "GET /api/v1/me",
      "GET /assets/*",
      "GET /auth/callback",
      "GET /auth/login",
      "POST /auth/logout",
    ]);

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
    [
      "an action on a method that the contract has no word for",
      (api, ready) => api.on("HEAD", "/v1/more", serve(ready.listBoards, { respond })),
      "HEAD /api/v1/more: an action answers GET, POST, PUT, PATCH, DELETE and nothing else.",
    ],
    [
      "a middleware that answers alone",
      (api) =>
        api.get(
          "/hidden",
          middleware(async () => new Response("hello")),
        ),
      "GET /api/hidden has only middleware",
    ],
    [
      "two fields from one name in the address",
      (api) =>
        api.put(
          "/v1/pairs/:name",
          serve(pairs.joinPair, { path: { left: "name", right: "name" }, respond }),
        ),
      "PUT /api/v1/pairs/:name has :name 1 times and uses it 2 times",
    ],
    [
      "one name twice in the address",
      (api, ready) =>
        api.get(
          "/v1/boards/:board/in/:board",
          serve(ready.openBoard, { path: { id: "board" }, respond }),
        ),
      "has :board 2 times and uses it 1 times",
    ],
    [
      "a role with no tenant in the address",
      (api, ready) => api.put("/v1/board", serveJson(ready.renameBoard, { respond })),
      "PUT /api/v1/board has no :tenantId",
    ],
    [
      "a field that takes the name of the tenant in the address",
      (api) =>
        api.put(
          "/v1/tenants/:tenantId/mark",
          serve(pairs.markTenant, { path: { label: "tenantId" }, respond }),
        ),
      "has :tenantId 1 times and uses it 2 times",
    ],
    [
      "two names for one address",
      (api, ready) =>
        api.delete("/v1/boards/:id", serve(ready.openBoard, { path: { id: "id" }, respond })),
      "/api/v1/boards/:board and /api/v1/boards/:id are one address",
    ],
    [
      "a GET of an action that needs a key",
      (api, ready) =>
        api.get("/public/make", serve(ready.makeResult, { query: { text: String }, respond })),
      "a GET takes no idempotency key, so it may not be once",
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

describe("a query string", () => {
  const { signIn } = testDependencies();

  it("may give one of a list of texts, also a named one, and a number", () => {
    const notes = publicArea(signIn).get(
      "/",
      serve(pairs.sortNotes, { query: { order: String, by: String, page: Number }, respond }),
    );

    const { actions } = manifestOf(new Hono<AppEnv>().route("/api/notes", notes));

    expect(actions.map(({ route }) => route.fields)).toEqual([
      { order: { in: "query" }, by: { in: "query" }, page: { in: "query" } },
    ]);
  });

  it("may not give a text as a number", () => {
    const notes = publicArea(signIn).get(
      "/",
      // @ts-expect-error A text is not read as a number.
      serve(pairs.sortNotes, { query: { order: Number, by: String, page: Number }, respond }),
    );

    expect(() => manifestOf(new Hono<AppEnv>().route("/api/notes", notes))).toThrow(
      "order is read from the query as Number",
    );
  });
});
