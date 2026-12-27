// A small product that exists only in tests: public results, boards of a user, pages of a tenant.
import { Effect, Option, Schema } from "effect";
import { Hono } from "hono";

import { publicArea, signedInArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { type FindRole, membership } from "../../src/server/app/middleware/membership.ts";
import { meRoutes } from "../../src/server/app/routes/me.ts";
import { type AppDependencies, createShell } from "../../src/server/app/shell.ts";
import {
  action,
  implement,
  noInput,
  Refused,
  type Role,
} from "../../src/server/business/action/action.ts";
import { Auth } from "../../src/server/business/auth/auth.ts";
import { newPublicId, PublicId, UserId } from "../../src/server/foundation/ids.ts";
import { TENANT } from "./calls.ts";
import { PROVIDER } from "./idp.ts";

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
  labelResult: action({
    name: "label_result",
    does: "Change the text of a result.",
    allowed: "anyone",
    input: Schema.Struct({ id: PublicId, text: Text }),
    output: Result,
    refuses: ["not-found"],
  }),
  openBoard: action({
    name: "open_board",
    does: "Open one of my boards.",
    allowed: "signed-in",
    input: Schema.Struct({ id: PublicId }),
    output: Schema.Struct({ id: PublicId }),
    refuses: [],
  }),
  listBoards: action({
    name: "list_boards",
    does: "List my boards.",
    allowed: "signed-in",
    input: noInput,
    output: Schema.Struct({ owner: UserId }),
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

// By the name that the provider has for each user.
const ROLES = new Map<string, Role>([
  ["olga", "owner"],
  ["adam", "admin"],
  ["mia", "member"],
]);

const findRole: FindRole = (userId, tenantId) =>
  Effect.gen(function* () {
    if (tenantId !== TENANT) {
      return null;
    }

    for (const [subject, role] of ROLES) {
      const user = yield* Auth.use((auth) =>
        auth.userOf({ issuer: PROVIDER.issuer, subject }, false),
      );

      if (Option.contains(user, userId)) {
        return role;
      }
    }

    return null;
  });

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
    labelResult: (_call, { id, text }) => {
      const row = results.get(id);

      return row === undefined
        ? Effect.fail(new Refused("not-found"))
        : Effect.sync(() => {
            results.set(id, { ...row, text });

            return { id, text };
          });
    },
    openBoard: (_call, { id }) => Effect.succeed({ id }),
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
        publicArea(signIn)
          .post(
            "/results",
            serveJson(ready.makeResult, {
              respond: (c, result) => c.json(result, 201),
            }),
          )
          .get(
            "/result",
            serve(ready.readResult, {
              query: { id: String },
              respond: (c, result) => c.json(result, 200),
            }),
          )
          .post(
            "/result/label",
            serveJson(ready.labelResult, {
              query: { id: String },
              respond: (c, result) => c.json(result, 200),
            }),
          ),
      )
      .route(
        "/v1",
        signedInArea(signIn)
          .route("/me", meRoutes)
          .get(
            "/boards",
            serve(ready.listBoards, {
              respond: (c, boards) => c.json(boards, 200),
            }),
          )
          .get(
            "/boards/:board",
            serve(ready.openBoard, {
              path: { id: "board" },
              respond: (c, board) => c.json(board, 200),
            }),
          )
          .use("/tenants/:tenantId/*", membership(findRole))
          .put(
            "/tenants/:tenantId/board",
            serveJson(ready.renameBoard, {
              respond: (c, board) => c.json(board, 200),
            }),
          )
          .post(
            "/tenants/:tenantId/board/delete",
            serveJson(ready.deleteBoard, {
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
