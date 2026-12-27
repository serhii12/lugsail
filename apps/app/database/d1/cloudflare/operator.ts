import { Effect, Schema } from "effect";

import { askCloudflare, type CloudflareFailure } from "../../../hosting/cloudflare/deploy-api.ts";
import type { Values } from "../../../hosting/deploy.ts";
import { type OnDatabase, Repairable } from "../../../hosting/operator.ts";
import type { D1OneByOne } from "../../../src/server/foundation/d1.ts";
import { operatorStores } from "./composition.ts";
import { idProblems, missingDatabase } from "./deploy-checks.ts";

// An answer without the count of changed rows is a failure, and never a zero.
const decodeAnswer = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      success: Schema.Literal(true),
      result: Schema.Tuple([
        Schema.Struct({
          success: Schema.Literal(true),
          results: Schema.Array(Schema.Unknown),
          meta: Schema.Struct({ changes: Schema.Number }),
        }),
      ]),
    }),
  ),
);

// Each statement is a request of its own. The SQL and its values go in the body, because `cf d1 query`
// takes them as arguments, and other programs on the machine can read those.
export const overRest = (id: string, values: Values): D1OneByOne => ({
  prepare: (sql) => {
    const withParams = (params: ReadonlyArray<string>) => ({
      all: async () => {
        const path = `/accounts/${values["CLOUDFLARE_ACCOUNT_ID"] ?? ""}/d1/database/${id}/query`;
        const body = { sql, params };

        const answer = await askCloudflare(path, values, { method: "POST", body }).catch(
          (error: CloudflareFailure) => {
            throw error.kind === "denied"
              ? new Repairable(
                  "Cloudflare refused the API token. Give it D1 Write on this account.",
                )
              : error;
          },
        );

        return decodeAnswer(answer).result[0];
      },
    });

    return { ...withParams([]), bind: (...params) => withParams(params.map(String)) };
  },
});

const missingValue = (values: Values): string | undefined => {
  if ((values["CLOUDFLARE_API_TOKEN"] ?? "") === "") {
    return "CLOUDFLARE_API_TOKEN has no value. Set it in your shell, to an API token with D1 Write.";
  }

  return (values["CLOUDFLARE_ACCOUNT_ID"] ?? "") === ""
    ? "CLOUDFLARE_ACCOUNT_ID has no value. Set it in your shell, to the account that has the database."
    : undefined;
};

export const operatorOn = (id: string, values: Values): OnDatabase => {
  const problem = missingDatabase(id)?.fix ?? idProblems(id)[0] ?? missingValue(values);

  return problem === undefined
    ? {
        ok: true,
        run: (program) =>
          Effect.runPromise(Effect.provide(program, operatorStores(overRest(id, values)))),
      }
    : { ok: false, problem };
};
