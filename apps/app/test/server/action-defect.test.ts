import { Effect, Layer, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import {
  action,
  execute,
  implement,
  noInput,
  Refused,
} from "../../src/server/business/action/action.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import { memoryIdempotencyStore } from "../../src/server/business/idempotency/internal/stores/memory.ts";
import { callFrom } from "../support/calls.ts";
import { SESSION } from "../support/cookies.ts";
import { testDependencies, testEnv } from "../support/server.ts";

const actions = {
  close: action({
    name: "close_board",
    does: "Close the board.",
    allowed: ["owner"],
    input: noInput,
    output: Schema.Null,
    refuses: ["already-closed"],
  }),
};

// JSON.parse returns `any`, so the wrong code gets past the types without a cast.
const undeclared: "already-closed" = JSON.parse('"not-found"');

const ready = implement(actions, { close: () => Effect.fail(new Refused(undeclared)) });

const close = Effect.orDie(
  execute(ready.close, { ...callFrom("http", "session", "owner"), idempotencyKey: null }, {}),
).pipe(Effect.provide(memoryIdempotencyStore()));

describe("a refusal that the action does not declare", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is a plain 500 for the caller, and its code is in the log", async () => {
    const lines: string[] = [];

    for (const method of ["log", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((line: string) => {
        lines.push(line);
      });
    }

    const crashing = Layer.effect(
      SessionStore,
      SessionStore.use((store) =>
        Effect.succeed({ ...store, find: () => Effect.flatMap(close, () => Effect.never) }),
      ),
    ).pipe(Layer.provide(memorySessionStore()));

    const response = await createApp(testDependencies(crashing)).request(
      "/api/v1/me",
      { headers: { cookie: `${SESSION}=any` } },
      testEnv(),
    );

    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).not.toContain("not-found");
    expect(lines.map((line) => JSON.parse(line).error_name)).toEqual([
      "UndeclaredRefusal/not-found",
    ]);
  });
});
