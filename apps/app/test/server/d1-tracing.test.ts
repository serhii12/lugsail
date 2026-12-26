import { afterAll, beforeAll } from "vite-plus/test";

import { liveServices } from "../../database/d1/composition.ts";
import { applyMigrations, migrationFiles } from "../../database/d1/migrations.ts";
import { cloudflareTracingContract } from "../contracts/cloudflare-tracing.ts";
import { tracingContract } from "../contracts/tracing.ts";
import { createD1 } from "../support/d1.ts";
import { testEnv } from "../support/server.ts";
import { startTraced, type Traced } from "../support/traces.ts";

let database: Awaited<ReturnType<typeof createD1>>;
let traced: Traced;

beforeAll(async () => {
  database = await createD1();
  traced = await startTraced("database/d1/composition.ts", { type: "d1", id: "traced" });
  await applyMigrations(await traced.miniflare.getD1Database("DB"), migrationFiles());
}, 60_000);

afterAll(async () => {
  await Promise.all([traced.miniflare.dispose(), database.dispose()]);
});

tracingContract(() => ({
  services: () => liveServices({ ...testEnv(), DB: database.db }),
  refuseClaims: async () => {
    await database.db
      .prepare(
        `CREATE TRIGGER refuse BEFORE INSERT ON idempotency_keys
         BEGIN SELECT RAISE(ABORT, 'refused ' || NEW.request_key); END`,
      )
      .run();
  },
}));

cloudflareTracingContract(() => traced);
