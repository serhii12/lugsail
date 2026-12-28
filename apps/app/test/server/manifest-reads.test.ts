import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { expect, it } from "vite-plus/test";

import { signedInArea } from "../../src/server/app/areas.ts";
import { serve } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { manifestOf } from "../../src/server/app/manifest.ts";
import { action, implement, noInput } from "../../src/server/business/action/action.ts";
import { testDependencies } from "../support/server.ts";

const VISIT = {
  does: "Do something about a visit.",
  allowed: "signed-in",
  input: noInput,
  output: Schema.Null,
  refuses: [],
} as const;

const actions = {
  show: action({ ...VISIT, name: "show_visit" }),
  record: action({ ...VISIT, name: "record_visit", records: "visit.recorded" }),
  repeat: action({ ...VISIT, name: "repeat_visit", once: true }),
  count: action({ ...VISIT, name: "count_visit", costs: true }),
  clear: action({ ...VISIT, name: "clear_visit", confirm: true }),
};

const nothing = () => Effect.succeed(null);

const ready = implement(actions, {
  show: nothing,
  record: nothing,
  repeat: nothing,
  count: nothing,
  clear: nothing,
});

const { signIn } = testDependencies();
const respond = (c: { body: (body: null, status: 204) => Response }) => c.body(null, 204);

const routes = {
  show: serve(ready.show, { respond }),
  record: serve(ready.record, { respond }),
  repeat: serve(ready.repeat, { respond }),
  count: serve(ready.count, { respond }),
  clear: serve(ready.clear, { respond }),
};

const joinAt = (path: string, method: "GET" | "POST", name: keyof typeof routes) =>
  manifestOf(new Hono<AppEnv>().route(path, signedInArea(signIn).on(method, "/", routes[name])));

// The API, and a page outside of it.
it.each(["/api/v1/visit", "/visit"])("a GET of %s runs only what changes nothing", (path) => {
  for (const name of ["record", "repeat", "count", "clear"] as const) {
    expect(() => joinAt(path, "GET", name)).toThrow(
      `GET ${path}: a GET only reads, so it may not run ${name}_visit`,
    );
    expect(() => joinAt(path, "POST", name)).not.toThrow();
  }

  expect(() => joinAt(path, "GET", "show")).not.toThrow();
});
