import { Effect, Schema } from "effect";
import { Hono } from "hono";

import { publicArea } from "../../src/server/app/areas.ts";
import { serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { type AppDependencies, createShell } from "../../src/server/app/shell.ts";
import { action, implement, Refused } from "../../src/server/business/action/action.ts";
import { DatabaseProbe } from "../../src/server/foundation/database-probe.ts";

const Text = Schema.String.check(Schema.isMaxLength(100));

const actions = {
  askAround: action({
    name: "ask_around",
    does: "Ask the database and another service.",
    allowed: "anyone",
    once: true,
    input: Schema.Struct({ text: Text }),
    output: Schema.Struct({ text: Text }),
    refuses: ["not-today"],
  }),
};

type Wiring = Pick<AppDependencies, "services" | "tracing"> & {
  readonly callOut: () => Promise<void>;
};

export const tracedApp = ({ callOut, ...wiring }: Wiring) => {
  const { askAround } = implement(actions, {
    askAround: (_call, { text }) =>
      Effect.gen(function* () {
        if (text.startsWith("refuse")) {
          return yield* Effect.fail(new Refused("not-today"));
        }

        if (text.startsWith("crash")) {
          yield* Effect.log(text);

          return yield* Effect.die(new TypeError(text));
        }

        yield* DatabaseProbe.use((probe) => probe.check);
        yield* Effect.promise(callOut);

        return { text };
      }),
  });

  return createShell(
    {
      ...wiring,
      signIn: null,
      botCheck: null,
      email: null,
      payments: null,
      wakeJobs: null,
      callerAddress: () => undefined,
    },
    new Hono<AppEnv>().route(
      "/public",
      publicArea(null).post(
        "/ask",
        serveJson(askAround, { respond: (c, answer) => c.json(answer, 200) }),
      ),
    ),
  );
};
