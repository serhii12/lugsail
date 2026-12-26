import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { publicArea } from "../../src/server/app/areas.ts";
import { serve, serveJson } from "../../src/server/app/door.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";
import { setup } from "../support/boards-client.ts";
import { createBoards } from "../support/boards.ts";

describe("an ID in the path", () => {
  it.each([
    ["serve", serve],
    ["serveJson", serveJson],
  ])("stops the start-up when anyone may call the action, with %s", (_name, make) => {
    const { ready } = createBoards();

    const add = () =>
      publicArea().on(
        "POST",
        "/things/:id",
        make(ready.readResult, { path: { id: "id" }, respond: (c) => c.body(null, 204) }),
      );

    expect(add).toThrow(
      'read_result: anyone may call it, and the PublicId "id" is all that it takes. The traces keep a path, so take it from the query string: query: { id: "id" }.',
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
      query: { text: "text" },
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
