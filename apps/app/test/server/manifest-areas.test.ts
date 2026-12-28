import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { publicArea, signedInArea } from "../../src/server/app/areas.ts";
import { validJson, validQuery } from "../../src/server/app/decode.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { manifestOf } from "../../src/server/app/manifest.ts";
import { middleware } from "../../src/server/app/middleware/known.ts";
import { membership } from "../../src/server/app/middleware/membership.ts";
import { pagesAt } from "../../src/server/app/pages.ts";
import { problems } from "../../src/server/app/problem.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { createBoards } from "../support/boards.ts";
import { testDependencies } from "../support/server.ts";

const Text = Schema.String.check(Schema.isMaxLength(9));

const respond = (c: { body: (body: null, status: 204) => Response }) => c.body(null, 204);

const hello = () => new Response("hello");

type Routes = Pick<Hono<AppEnv>, "routes">;

// Mounts the area itself, so that the app that is checked comes from the constructor, as the lint asks.
type Mount = (api: Hono<AppEnv>) => Routes;

const joinOf = (mount: Mount) => () => {
  const api = new Hono<AppEnv>();

  mount(api);

  return manifestOf(new Hono<AppEnv>().route("/api/some", api));
};

const plainOf = (app: Routes) => manifestOf(app).plain;

describe("the area of an action", () => {
  const { signIn } = testDependencies();
  const { ready } = createBoards();
  const noRole = membership(() => Effect.succeed(null));
  const otherRole = membership(() => Effect.succeed("owner"));
  const listBoards = serve(ready.listBoards, { respond });
  const readResult = serve(ready.readResult, { query: { id: String }, respond });
  const renameBoard = serveJson(ready.renameBoard, { respond });

  it.each<[string, Mount, string]>([
    [
      "for anyone, in signedInArea",
      (api) => api.route("/", signedInArea(signIn).get("/", readResult)),
      "anyone may call read_result, so mount it in publicArea",
    ],
    [
      "for anyone, in no area",
      (api) => api.get("/", readResult),
      "anyone may call read_result, so mount it in publicArea",
    ],
    [
      "for people with an account, in publicArea",
      (api) => api.route("/", publicArea(signIn).get("/", listBoards)),
      "list_boards needs someone signed in, so mount it in signedInArea",
    ],
    [
      "for people with an account, before the sign-in is checked",
      (api) => api.get("/", listBoards).route("/", signedInArea(signIn)),
      "list_boards needs someone signed in",
    ],
    [
      "for a role, with nothing that finds the role",
      (api) => api.route("/", signedInArea(signIn).put("/:tenantId", renameBoard)),
      "rename_board asks for a role, so put membership() before it",
    ],
    [
      "for a role, with the role looked up on other addresses only",
      (api) =>
        api.route(
          "/",
          signedInArea(signIn).use("/:tenantId/more/*", noRole).put("/:tenantId", renameBoard),
        ),
      "rename_board asks for a role",
    ],
    [
      "for a role that is looked up before the sign-in is checked",
      (api) =>
        api
          .use("/:tenantId/*", noRole)
          .route("/", signedInArea(signIn).put("/:tenantId", renameBoard)),
      "rename_board asks for a role",
    ],
    [
      "for a role that two different functions look up",
      (api) =>
        api.route(
          "/",
          signedInArea(signIn)
            .use("/:tenantId/*", noRole)
            .use("/:tenantId", otherRole)
            .put("/:tenantId", renameBoard),
        ),
      "PUT /api/some/:tenantId has 2 role finders before it",
    ],
  ])("stops the start-up when it is wrong: %s", (_case, mount, message) => {
    expect(joinOf(mount)).toThrow(message);
  });

  it("is right for each of them in its own area", () => {
    const areas = [
      publicArea(signIn).get("/", readResult),
      signedInArea(signIn).get("/", listBoards),
      signedInArea(signIn).use("/:tenantId/*", noRole).put("/:tenantId", renameBoard),
    ];

    const joined = areas.map((area) => joinOf((api) => api.route("/", area))().actions.length);

    expect(joined).toEqual([1, 1, 1]);
  });

  it("may look up the role two times with one function", () => {
    const twice = signedInArea(signIn)
      .use("/:tenantId/*", noRole)
      .use("/:tenantId", noRole)
      .put("/:tenantId", renameBoard);

    expect(joinOf((api) => api.route("/", twice))().actions).toHaveLength(1);
  });

  it("counts for a page too, which is not in the contract", () => {
    const page = pagesAt("/r").get("/", readResult);
    const shell = createShell(testDependencies(), new Hono<AppEnv>(), page);

    expect(manifestOf(shell)).toMatchObject({
      actions: [],
      pages: [{ name: "read_result", allowed: "anyone", route: "GET /r" }],
    });
    expect(() =>
      createShell(testDependencies(), new Hono<AppEnv>(), pagesAt("/b").get("/", listBoards)),
    ).toThrow("list_boards needs someone signed in");
  });
});

describe("a handler that runs no action", () => {
  it("is in the list wherever it is, also for every method and before an action", () => {
    const { ready } = createBoards();

    const page = pagesAt("/r").get(
      "/",
      hello,
      serve(ready.readResult, { query: { id: String }, respond }),
    );

    expect(plainOf(new Hono<AppEnv>().get("/api/hello", hello))).toEqual(["GET /api/hello"]);
    expect(plainOf(new Hono<AppEnv>().post("/hello", hello))).toEqual(["POST /hello"]);
    expect(plainOf(new Hono<AppEnv>().all("/auth/extra", hello))).toEqual(["ALL /auth/extra"]);
    expect(plainOf(new Hono<AppEnv>().route("/", page))).toEqual(["GET /r"]);
    expect(plainOf(new Hono<AppEnv>().get("/api", hello))).toEqual(["GET /api"]);
  });

  it("cannot hide as a middleware outside of the API", () => {
    const hidden = middleware(async () => new Response("hello"));

    expect(() => plainOf(new Hono<AppEnv>().post("/hidden", hidden))).toThrow(
      "POST /hidden has only middleware",
    );
  });

  it("does not compile as a middleware when it gives a typed answer", () => {
    const { ready } = createBoards();

    // In front of an action, each one would answer first, and no list would show it.
    expect(() => {
      // @ts-expect-error An answer that is no problem.
      publicArea(null).use(middleware(async (c) => c.json({ ok: true }, 200)));
      // @ts-expect-error The same outside of the API.
      pagesAt("/r").use(middleware(async (c) => c.json({ ok: true }, 200)));
      // @ts-expect-error An empty answer.
      middleware(async (c) => c.body(null, 204));
      // @ts-expect-error A route of an action.
      middleware(serveJson(ready.makeResult, { respond: (c, made) => c.json(made, 201) }));
      middleware(async (c) => problems.notFound(c));
      middleware(async (_c, next) => next());
    }).not.toThrow();
  });

  it("may check its query and its body first", async () => {
    const app = new Hono<AppEnv>()
      .get("/api/ping", validQuery(Schema.Struct({ at: Text })), (c) =>
        c.json(c.req.valid("query"), 200),
      )
      .post("/api/ping", validJson(Schema.Struct({ at: Text })), (c) => c.body(null, 204));

    expect(plainOf(app)).toEqual(["GET /api/ping", "POST /api/ping"]);
    expect(await (await app.request("/api/ping?at=noon")).json()).toEqual({ at: "noon" });
  });
});
