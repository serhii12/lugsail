import type { DatabaseDeploy } from "../../../database/cloudflare.ts";
import type { Values } from "../../deploy.ts";
import { canAsk, type Print, runCf } from "../cf.ts";
import { checkAccount } from "../deploy-account.ts";
import { secretValues } from "../deploy-rules.ts";
import { hidden } from "../hide.ts";
import { inPrivateFile } from "../private-file.ts";
import type { Cloud, Database } from "./cloud.ts";
import { liveVersions } from "./live-versions.ts";

interface Parts {
  readonly worker: {
    readonly name: string;
    readonly domains: ReadonlyArray<string>;
    readonly needsPaidPlan: boolean;
    readonly env: Parameters<typeof secretValues>[0];
  };
  readonly database: DatabaseDeploy;
  // The names of the values that nothing may show.
  readonly secrets: ReadonlyArray<string>;
  // Shows a person what `cf` says, once the secrets are out.
  readonly print: Print;
  // The path of the `cf` command.
  readonly cf: string;
}

const findDatabase = async ({ worker, database }: Parts, values: Values): Promise<Database> => {
  const { maker } = database;

  const missing =
    database.missing === undefined
      ? undefined
      : { ...database.missing, canMake: maker !== undefined };

  try {
    const state = await database.check(values);

    if (missing === undefined || maker === undefined || !canAsk(values)) {
      return { missing, ...state };
    }

    const { problems, notes } = await maker.look(worker.name, values);

    return {
      missing,
      ...state,
      problems: [...state.problems, ...problems],
      notes: [...state.notes, ...notes],
    };
  } catch (error) {
    const problem = error instanceof Error ? error.message : "The database check failed.";

    return { missing, problems: [problem], notes: [], migrateTo: undefined };
  }
};

const printFor =
  ({ secrets, print }: Parts, values: Values): Print =>
  (line) => {
    print(hidden(line, secrets, values));
  };

const ship = async (parts: Parts, commit: string, values: Values): Promise<void> => {
  const { worker, cf } = parts;

  // Without --no-provision, `cf` makes a new database for a binding that has no ID.
  const flags = ["--mode", "production", "--prebuilt", "--no-provision"];
  const names = ["--tag", commit, "--message", commit];

  // A Worker that does not exist yet cannot hold secrets, so they go with the version.
  const isShipped = await inPrivateFile(
    "secrets.json",
    JSON.stringify(secretValues(worker.env, values)),
    (path) =>
      runCf(
        values,
        ["deploy", ...flags, ...names, "--secrets-file", path],
        printFor(parts, values),
        cf,
      ),
  );

  if (!isShipped) {
    throw new Error("cf could not deploy the build. Its own message is above.");
  }
};

export const liveCloud = (parts: Parts): Cloud => ({
  findDatabase: (values) => findDatabase(parts, values),

  findAccount: (values) => checkAccount(parts.worker, values),

  make: (name, values) => {
    const { missing, maker } = parts.database;

    return missing === undefined || maker === undefined
      ? Promise.reject(new Error(missing?.fix ?? "The database is made already."))
      : maker.make(name, values, printFor(parts, values));
  },

  migrate: (values) => parts.database.migrate(values, printFor(parts, values)),

  ship: (commit, values) => ship(parts, commit, values),

  ...liveVersions(parts.worker.name, parts.cf),
});
