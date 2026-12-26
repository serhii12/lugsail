// A small product that exists only in tests: public results, boards of a user, pages of a tenant.
import { Effect, Schema } from "effect";
import { Hono } from "hono";

import { publicArea, signedInArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { type FindRole, membership } from "../../src/server/app/middleware/membership.ts";
import { type AppDependencies, createShell } from "../../src/server/app/shell.ts";
import {
  action,
  implement,
  noInput,
  Refused,
  type Role,
} from "../../src/server/business/action/action.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";
import { TENANT } from "./calls.ts";

const Text = Schema.String.check(Schema.isMaxLength(20));
const Result = Schema.Struct({ id: PublicId, text: Text });

export const actions = {
  makeResult: action({
    name: "make_result",
    does: "Make a result.",
    allowed: "anyone",
    once: true,
    costs: true,
    input: Schema.Struct({ text: Text }),
    output: Result,
    refuses: [],
  }),
  readResult: action({
    name: "read_result",
    does: "Read a result.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId }),
    output: Result,
    refuses: ["not-found"],
  }),
  listBoards: action({
    name: "list_boards",
    does: "List my boards.",
    allowed: "signed-in",
    input: noInput,
    output: Schema.Struct({ owner: Text }),
    refuses: [],
  }),
  renameBoard: action({
    name: "rename_board",
    does: "Rename the board.",
    allowed: ["owner", "admin"],
    input: Schema.Struct({ name: Text }),
    output: Schema.Struct({ name: Text, run: Schema.Int }),
    refuses: ["name-taken"],
  }),
  deleteBoard: action({
    name: "delete_board",
    does: "Delete the board.",
    allowed: ["owner"],
    confirm: true,
    input: noInput,
    output: Schema.Null,
    refuses: [],
  }),
};

const ROLES = new Map<string, Role>([
  ["olga", "owner"],
  ["adam", "admin"],
  ["mia", "member"],
]);

const findRole: FindRole = (userId, tenantId) =>
  Effect.succeed(tenantId === TENANT ? (ROLES.get(userId) ?? null) : null);

export interface Plans {
  // Runs inside rename_board, with the number of the run: 1 for the first.
  readonly renaming?: (run: number) => Effect.Effect<void>;
}

export const createBoards = ({ renaming = () => Effect.void }: Plans = {}) => {
  const results = new Map<string, typeof Result.Type & { readonly ip: string }>();
  const runs = { make: 0, rename: 0, delete: 0 };

  const ready = implement(actions, {
    // The row has one column more than the answer.
    makeResult: (_call, { text }) =>
      Effect.sync(() => {
        const row = { id: newPublicId(), text, ip: "secret-column" };

        runs.make += 1;
        results.set(row.id, row);

        return row;
      }),
    readResult: (_call, { id }) => {
      const row = results.get(id);

      return row === undefined ? Effect.fail(new Refused("not-found")) : Effect.succeed(row);
    },
    listBoards: ({ caller }) => Effect.succeed({ owner: caller.user.userId }),
    renameBoard: (_call, { name }) => {
      runs.rename += 1;

      const run = runs.rename;

      return name === "taken"
        ? Effect.fail(new Refused("name-taken"))
        : Effect.as(renaming(run), { name, run });
    },
    deleteBoard: () =>
      Effect.sync(() => {
        runs.delete += 1;

        return null;
      }),
  });

  const routes = ({ signIn }: Pick<AppDependencies, "signIn">) =>
    new Hono<AppEnv>()
      .route(
        "/public",
        publicArea()
          .post(
            "/results",
            serveJson(ready.makeResult, {
              input: ({ json }) => json,
              respond: (c, result) => c.json(result, 201),
            }),
          )
          .get(
            "/results/:id",
            serve(ready.readResult, {
              input: ({ path }) => ({ id: path["id"] }),
              respond: (c, result) => c.json(result, 200),
            }),
          ),
      )
      .route(
        "/v1",
        signedInArea(signIn)
          .get(
            "/boards",
            serve(ready.listBoards, {
              input: () => ({}),
              respond: (c, boards) => c.json(boards, 200),
            }),
          )
          .use("/tenants/:tenantId/*", membership(findRole))
          .put(
            "/tenants/:tenantId/board",
            serveJson(ready.renameBoard, {
              input: ({ json }) => json,
              respond: (c, board) => c.json(board, 200),
            }),
          )
          .post(
            "/tenants/:tenantId/board/delete",
            serveJson(ready.deleteBoard, {
              input: ({ json }) => json,
              respond: (c) => c.body(null, 204),
            }),
          ),
      );

  return { ready, results, routes, runs };
};

export type BoardsApi = ReturnType<ReturnType<typeof createBoards>["routes"]>;

export const boardsApp = (dependencies: AppDependencies, plans?: Plans) => {
  const { routes, ...boards } = createBoards(plans);

  return { ...boards, app: createShell(dependencies, routes(dependencies)) };
};
