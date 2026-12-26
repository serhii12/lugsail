import { Schema } from "effect";
import type { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { type Action, action, noInput } from "../../src/server/business/action/action.ts";
import { onceWithoutContract } from "../contracts/once.ts";
import { actions, boardsApp, createBoards } from "../support/boards.ts";
import { codesWithoutText, routeProblems } from "../support/route-inventory.ts";
import { testDependencies } from "../support/server.ts";

const PLAIN = new Set([
  "GET /auth/login",
  "GET /auth/callback",
  "POST /auth/logout",
  "GET /assets/*",
  "GET /api/v1/me",
  "GET /up",
  "GET /version.json",
]);

const boards = Object.values(actions);

const problemsWith = (
  change: (app: Hono<AppEnv>) => void,
  more: ReadonlyArray<Action> = boards,
  plain = PLAIN,
) => {
  const { app } = boardsApp(testDependencies());

  change(app);

  return routeProblems(app, more, plain);
};

const nothing = () => undefined;

describe("the check that routes and actions match", () => {
  it("passes when each action has a route", () => {
    expect(problemsWith(nothing)).toEqual([]);
  });

  it.each(["post", "all"] as const)("finds a route made with %s that runs no action", (method) => {
    const add = (app: Hono<AppEnv>) => app[method]("/api/v1/extra", (c) => c.body(null, 204));

    expect(problemsWith(add)).toEqual([
      `${method.toUpperCase()} /api/v1/extra has a handler that runs no action`,
    ]);
  });

  it("finds a handler that can answer before the action does", () => {
    const { app: other } = boardsApp(testDependencies());
    const real = other.routes.findLast(({ path }) => path.endsWith("/board/delete"));

    const add = (app: Hono<AppEnv>) =>
      app.post("/api/v1/extra", (c) => c.body(null, 204), real!.handler);

    expect(problemsWith(add)).toEqual(["POST /api/v1/extra has a handler that runs no action"]);
  });

  it.each([
    ["no `path`", {}, "/boards/:board/more", "does not use :board"],
    ["a wrong name in `path`", { path: { id: "id" } } as const, "/boards/more", "has no :id"],
  ])("finds an address and an action that do not fit: %s", (_case, use, path, problem) => {
    const { ready } = createBoards();

    const add = (app: Hono<AppEnv>) =>
      app.post(path, serveJson(ready.openBoard, { ...use, respond: (c) => c.body(null, 204) }));

    expect(problemsWith(add)).toEqual([`${path} ${problem}`]);
  });

  it("finds an action with no route", () => {
    const lost = action({
      name: "lose_board",
      does: "Lose the board.",
      allowed: "anyone",
      input: noInput,
      output: Schema.Null,
      refuses: [],
    });

    expect(problemsWith(nothing, [...boards, lost])).toEqual(["lose_board has no route"]);
  });

  it("finds a plain route that is gone, or that became an action", () => {
    expect(
      problemsWith(nothing, boards, new Set([...PLAIN, "GET /old", "GET /api/v1/boards"])),
    ).toEqual(["GET /api/v1/boards runs an action, so it is not plain", "GET /old does not exist"]);
  });
});

it("finds an action code whose text is missing, a group or waits for a value", () => {
  const texts = { fine: "Taken.", group: { a: "Taken." }, open: "{name} is taken." };

  expect(codesWithoutText([{ refuses: ["fine", "group", "open", "constructor"] }], texts)).toEqual([
    "group",
    "open",
    "constructor",
  ]);
});

it("finds a `once` action whose stores nothing tests", () => {
  const { ready } = createBoards();

  expect(onceWithoutContract(boards, [])).toEqual([
    "make_result is not in test/contracts/once-actions.ts",
  ]);
  expect(onceWithoutContract(boards, [{ ready: ready.makeResult }])).toEqual([]);
});
