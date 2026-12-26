import { Effect, Schema } from "effect";
import type { Context } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { publicArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";
import { setup } from "../support/boards-client.ts";
import { createBoards } from "../support/boards.ts";

const respond = (c: Context<AppEnv>) => c.body(null, 204);

describe("an ID in the path", () => {
  it.each(["serve", "serveJson"])("stops the start-up of a public route made with %s", (name) => {
    const { ready } = createBoards();

    const handler = () =>
      name === "serve"
        ? serve(ready.readResult, { path: { id: "id" }, respond })
        : serveJson(ready.readResult, { path: { id: "id" }, respond });

    expect(() => publicArea(null).post("/things/:id", handler())).toThrow(
      'read_result: anyone may call it, and the PublicId "id" is all that it takes. The traces keep a path, so take it from the query string: query: { id: String }.',
    );
  });

  it("is found under any name, also with a description", () => {
    const readThing = action({
      name: "read_thing",
      does: "Read a thing.",
      allowed: "anyone",
      input: Schema.Struct({ result: PublicId.annotate({ description: "Names the result." }) }),
      output: Schema.Null,
      refuses: [],
    });

    const ready = implement({ readThing }, { readThing: () => Effect.succeed(null) });

    const add = () =>
      serve(ready.readThing, { path: { result: "id" }, respond: (c) => c.body(null, 204) });

    expect(add).toThrow('the PublicId "result"');
  });

  it("works for someone signed in", async () => {
    const { send, signedIn } = setup();
    const id = newPublicId();

    const response = await send(`/api/v1/boards/${id}`, {
      headers: await signedIn("mia", "token"),
    });

    expect(await response.json()).toEqual({ id });
  });
});

it("a value from the query string wins over the same one from the path and the body", async () => {
  const { app, ready, send } = setup();

  app.post(
    "/api/public/make/:text",
    serveJson(ready.makeResult, {
      path: { text: "text" },
      // @ts-expect-error The path gives this field.
      query: { text: String },
      respond: (c, { text }) => c.json(text, 201),
    }),
  );

  const response = await send("/api/public/make/path?text=query", {
    method: "POST",
    json: { text: "body" },
    headers: { "idempotency-key": crypto.randomUUID() },
  });

  expect(await response.json()).toBe("query");
});

describe("the query string of a route", () => {
  const Text = Schema.String.check(Schema.isMaxLength(9));

  const input = Schema.Struct({
    boardId: PublicId,
    after: Schema.optionalKey(Text),
    limit: Schema.optionalKey(Schema.Int),
  });

  const { listNotes } = implement(
    {
      listNotes: action({
        name: "list_notes",
        does: "List the notes of a board.",
        allowed: "signed-in",
        input,
        output: input,
        refuses: [],
      }),
    },
    { listNotes: (_call, asked) => Effect.succeed(asked) },
  );

  const { app, send, signedIn } = setup();
  const boardId = newPublicId();

  app
    .get(
      "/api/v1/notes",
      serve(listNotes, {
        query: { boardId: String, after: String, limit: Number },
        respond: (c, asked) => c.json(asked, 200),
      }),
    )
    .post(
      "/api/v1/notes",
      serveJson(listNotes, {
        query: { boardId: String, limit: Number },
        respond: (c, asked) => c.json(asked, 200),
      }),
    );

  it.each([
    ["with each value in its type", `boardId=${boardId}&limit=2`, 200],
    ["with a bad ID, as an address of nothing", "boardId=short", 404],
    ["with no ID", "limit=2", 404],
    ["with an ID that is sent twice", `boardId=${boardId}&boardId=${boardId}`, 404],
    ["with a bad page", `boardId=${boardId}&limit=many`, 422],
    ["with a page that is sent twice", `boardId=${boardId}&after=a&after=b`, 422],
    ["with a name that nobody declared", `boardId=${boardId}&owner=me`, 422],
  ])("is answered %s", async (_case, query, status) => {
    const headers = await signedIn("mia", "token");

    expect((await send(`/api/v1/notes?${query}`, { headers })).status).toBe(status);
  });

  it("is not filled in from the body", async () => {
    const response = await send(`/api/v1/notes?boardId=${boardId}`, {
      method: "POST",
      json: { boardId: newPublicId(), after: "a", limit: 5 },
      headers: await signedIn("mia", "token"),
    });

    expect(await response.json()).toEqual({ boardId, after: "a" });
  });

  it("has a reader for each field, or the route does not compile", () => {
    expect(() => {
      // @ts-expect-error Nothing gives `after` and `limit`.
      serve(listNotes, { path: { boardId: "id" }, respond });
      // @ts-expect-error A number is not read as text.
      serveJson(listNotes, { query: { limit: String }, respond });
      // @ts-expect-error The action has no such field.
      serveJson(listNotes, { query: { owner: String }, respond });
    }).not.toThrow();
  });
});
