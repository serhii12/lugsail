import { Effect } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { OnDatabase } from "../../hosting/operator.ts";
import { operatorStores } from "./composition.ts";
import { withConnection } from "./connect.ts";

// One direct connection for one command.
export const operatorOn = (url: string, ca?: string): OnDatabase => ({
  ok: true,
  run: (program) =>
    withConnection(
      url,
      (sql) => program.pipe(Effect.provide(operatorStores), Effect.provideService(SqlClient, sql)),
      ca,
    ),
});
