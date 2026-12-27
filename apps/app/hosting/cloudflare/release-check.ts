import { Effect, type Layer } from "effect";

import {
  askDatabase,
  type Features,
  settingsOf,
  settingsText,
} from "../../src/server/app/release.ts";
import type { AppServices } from "../../src/server/app/services.ts";
import { createWideEvent, emitError } from "../../src/server/foundation/telemetry.ts";
import type { HostEnv } from "../host.ts";

// For the jobs. A release whose newest migration did not run, or whose
// settings are not whole, runs no job. Its jobs stay in the database for a ready release.
export const releaseCheck =
  <E extends HostEnv>(services: (env: E) => Layer.Layer<AppServices>, on: Features) =>
  async (env: E): Promise<boolean> => {
    const problems = settingsOf(on, env);

    const database = await Effect.runPromise(
      askDatabase.pipe(
        Effect.provide(services(env)),
        Effect.catchDefect(() => Effect.succeed("unreachable" as const)),
      ),
    );

    const ready = database === "ready" && problems.length === 0;

    if (!ready) {
      emitError(
        createWideEvent({
          version: env.VERSION.id,
          job_outcome: "not-ready",
          database,
          settings: settingsText(problems),
        }),
      );
    }

    return ready;
  };
