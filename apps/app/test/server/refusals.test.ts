import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { expect, it } from "vite-plus/test";

import type { AppEnv } from "../../src/server/app/env.ts";
import { refusalOf, refuse, STATUS } from "../../src/server/app/refusals.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { action, implement, Refused } from "../../src/server/business/action/action.ts";
import { PublicId } from "../../src/server/foundation/ids.ts";
import { testDependencies, testEnv } from "../support/server.ts";

const Text = Schema.String.check(Schema.isMaxLength(9));

const { ready } = implement(
  {
    ready: action({
      name: "list_notes",
      does: "List the notes of a board.",
      allowed: "signed-in",
      input: Schema.Struct({ board: Text, noteId: Text, seen: PublicId, limit: Text, text: Text }),
      output: Schema.Null,
      refuses: ["board-closed"],
    }),
  },
  { ready: () => Effect.succeed(null) },
);

// As a route would have it: /boards/:id?noteId=a&seen=b&limit=c, with `text` in the body.
const address = {
  ready,
  path: new Map([["board", "id"]]),
  query: { noteId: String, seen: String, limit: String },
};

const refusalFor = (refused: Refused) =>
  refusalOf(refused, address, { origin: "https://harbor.example", traceId: "trace-1" });

it("gives the status and the whole body of a refusal", () => {
  expect(refusalFor(new Refused("forbidden", { denied: true }))).toEqual({
    status: 403,
    body: {
      type: "https://harbor.example/api/actions.md#forbidden",
      status: 403,
      code: "forbidden",
      errors: null,
      traceId: "trace-1",
    },
    retryAfterSeconds: null,
    needs: null,
  });
});

it("takes the status of each code from the one table, and 409 for a code of an action", () => {
  for (const [code, status] of [...Object.entries(STATUS), ["board-closed", 409] as const]) {
    expect(refusalFor(new Refused(code))).toMatchObject({ status, body: { status, code } });
  }
});

it("keeps when to try again, and the right that the token lacks", () => {
  expect(refusalFor(new Refused("idempotency-key-in-use", { retryAfterSeconds: 3 }))).toMatchObject(
    { status: 409, retryAfterSeconds: 3, needs: null },
  );
  expect(refusalFor(new Refused("insufficient-scope", { needs: "write" }))).toMatchObject({
    status: 403,
    retryAfterSeconds: null,
    needs: "write",
  });
});

it.each([
  ["a field of the path", "board", "not-found"],
  ["an ID in the query string, by its name", "noteId", "not-found"],
  ["an ID in the query string, by its type", "seen", "not-found"],
  ["another field of the query string", "limit", "invalid-input"],
  ["a field of the body", "text", "invalid-input"],
])("answers a bad value of %s", (_case, field, code) => {
  const issues = [{ field, code: "invalid" }] as const;
  const { status, body } = refusalFor(new Refused("invalid-input", { issues }));

  expect({ status, code: body.code, errors: body.errors }).toEqual(
    code === "not-found"
      ? { status: 404, code, errors: null }
      : { status: 422, code, errors: issues },
  );
});

it("asks for a token with a 401 over HTTP", async () => {
  const api = new Hono<AppEnv>().get("/closed", (c) => refuse(c, "unauthenticated"));
  const app = createShell(testDependencies(), api);
  const response = await app.request("/api/closed", {}, testEnv());

  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toBe('Bearer realm="api"');
});
