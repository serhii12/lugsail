import { Option, Schema } from "effect";

import { tryCf } from "../../../database/cloudflare-make.ts";
import type { DatabaseDeploy } from "../../../database/cloudflare.ts";
import type { Values } from "../../deploy.ts";
import { askCf, canAsk, type Print, runCf } from "../cf.ts";
import { checkAccount } from "../deploy-account.ts";
import { secretValues } from "../deploy-rules.ts";
import { hidden } from "../hide.ts";
import { inPrivateFile } from "../private-file.ts";
import type { Cloud, Database, PutLive, Version } from "./cloud.ts";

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

const decodeDeployments = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      // First the one that answers visitors.
      deployments: Schema.Array(
        Schema.Struct({ versions: Schema.Array(Schema.Struct({ version_id: Schema.String })) }),
      ),
    }),
  ),
);

const decodeVersions = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        annotations: Schema.optionalKey(
          Schema.Struct({ "workers/tag": Schema.optionalKey(Schema.String) }),
        ),
      }),
    ),
  ),
);

const decodeNotFound = Schema.decodeUnknownOption(
  Schema.Struct({
    stderr: Schema.fromJsonString(
      Schema.Struct({ error: Schema.Struct({ status: Schema.Literal(404) }) }),
    ),
  }),
);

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

const readVersions = async (
  { worker, cf }: Parts,
  values: Values,
): Promise<ReadonlyArray<Version>> => {
  // Undefined when Cloudflare says that there is no such Worker.
  const list = async (what: string, ...more: ReadonlyArray<string>) => {
    try {
      return await askCf(values, ["workers", what, "list", "--worker", worker.name, ...more], cf);
    } catch (error) {
      if (Option.isSome(decodeNotFound(error))) {
        return undefined;
      }

      throw error;
    }
  };

  const [deployments, versions] = await Promise.all([
    list("deployments"),
    list("versions", "--per-page", "100"),
  ]);

  if (deployments === undefined && versions === undefined) {
    return [];
  }

  if (deployments === undefined || versions === undefined) {
    throw new Error("Only one of the two lists knows the Worker.");
  }

  const live = new Set(
    decodeDeployments(deployments).deployments[0]?.versions.map((version) => version.version_id),
  );

  const listed = decodeVersions(versions).map(({ id, annotations }) => ({
    id,
    commit: annotations?.["workers/tag"],
    live: live.has(id),
  }));

  // One that is older than the page still answers.
  const older = [...live].filter((id) => listed.every((version) => version.id !== id));

  return [...listed, ...older.map((id) => ({ id, commit: undefined, live: true }))];
};

// Cloudflare refuses a version with this code when a secret changed since then.
const SECRETS_CHANGED = 10_220;

const putLive = async (
  { worker, cf }: Parts,
  id: string,
  checks: "checked" | "bypassed",
  values: Values,
): Promise<PutLive> => {
  const lines: string[] = [];
  const versions = JSON.stringify([{ version_id: id, percentage: 100 }]);

  const create = ["workers", "deployments", "create", "--worker", worker.name];
  const all = ["--strategy", "percentage", "--versions", versions];
  const bypass = checks === "bypassed" ? ["--bypass-deployment-checks"] : [];

  const tried = await tryCf(askCf(values, [...create, ...all, ...bypass], cf), (line) => {
    lines.push(line);
  });

  if (tried.ok) {
    return { kind: "live" };
  }

  const changed = tried.errors.find(({ code }) => code === SECRETS_CHANGED);

  if (changed !== undefined) {
    return { kind: "secrets-changed", says: changed.message ?? "" };
  }

  // Without an answer of Cloudflare, `cf` itself says what is wrong, or nothing when its time ran out.
  const said = tried.errors.flatMap(({ message }) => message ?? []);
  const reason = (said.length > 0 ? said : lines).join(" ");

  throw new Error(reason === "" ? "cf gave no answer." : reason);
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

  versions: async (values) => {
    try {
      return await readVersions(parts, values);
    } catch (error) {
      throw new Error("cf could not list the versions of the Worker.", { cause: error });
    }
  },

  putLive: (id, checks, values) => putLive(parts, id, checks, values),
});
