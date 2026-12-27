import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { Option, Schema } from "effect";

import type { DatabaseDeploy } from "../../../database/cloudflare.ts";
import type { Values } from "../../deploy.ts";
import { checkHostname } from "../deploy-hostname.ts";
import { secretValues } from "../deploy-rules.ts";
import type { Cloud, Database, Version } from "./cloud.ts";

const APP_DIR = join(import.meta.dirname, "../../..");

export const CF = join(APP_DIR, "node_modules/.bin/cf");

interface Parts {
  readonly worker: {
    readonly name: string;
    readonly domains: ReadonlyArray<string>;
    readonly env: Parameters<typeof secretValues>[0];
  };
  readonly database: DatabaseDeploy;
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

const envWith = (values: Values): NodeJS.ProcessEnv => ({ ...process.env, ...values });

const findDatabase = async (database: DatabaseDeploy, values: Values): Promise<Database> => {
  const { missing } = database;

  try {
    const [problems, migrateTo] = await Promise.all([
      database.deployProblems(values),
      database.migrateTo(values),
    ]);

    return { missing, problems, migrateTo };
  } catch (error) {
    const problem = error instanceof Error ? error.message : "The database check failed.";

    return { missing, problems: [problem], migrateTo: undefined };
  }
};

const ship = async ({ worker, cf }: Parts, commit: string, values: Values): Promise<void> => {
  // A Worker that does not exist yet cannot hold secrets, so they go with the version. Nobody else can
  // open the folder.
  const folder = await mkdtemp(join(tmpdir(), "release-"));
  const secrets = join(folder, "secrets.json");

  try {
    await writeFile(secrets, JSON.stringify(secretValues(worker.env, values)), { mode: 0o600 });

    // Without --no-provision, `cf` makes a new database for a binding that has no ID.
    const flags = ["--mode", "production", "--prebuilt", "--no-provision"];
    const names = ["--tag", commit, "--message", commit, "--secrets-file", secrets];

    const deploying = spawn(cf, ["deploy", ...flags, ...names], {
      cwd: APP_DIR,
      env: envWith(values),
      stdio: "inherit",
    });

    const [status] = await once(deploying, "exit");

    if (status !== 0) {
      throw new Error("cf could not deploy the build. Its own message is above.");
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

const readVersions = async (
  { worker, cf }: Parts,
  values: Values,
): Promise<ReadonlyArray<Version>> => {
  // Undefined when Cloudflare says that there is no such Worker.
  const list = async (what: string, ...more: ReadonlyArray<string>) => {
    try {
      const { stdout } = await promisify(execFile)(
        cf,
        ["workers", what, "list", "--worker", worker.name, ...more],
        { env: envWith(values), timeout: 30_000, maxBuffer: 16 * 1_024 * 1_024 },
      );

      return stdout;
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

export const liveCloud = (parts: Parts): Cloud => ({
  findDatabase: (values) => findDatabase(parts.database, values),

  findAddress: async (values) => {
    const { name, domains } = parts.worker;
    const found = await Promise.all(domains.map((domain) => checkHostname(domain, name, values)));

    return {
      problems: found.flatMap(({ problems }) => problems),
      notes: found.flatMap(({ notes }) => notes),
    };
  },

  // `cf` can make it, but no release asks for that yet.
  make: (what, name) =>
    Promise.reject(new Error(`No command makes the ${what} ${name} yet. See docs/deploy.md.`)),

  migrate: (values) => parts.database.migrate(values),

  ship: (commit, values) => ship(parts, commit, values),

  versions: async (values) => {
    try {
      return await readVersions(parts, values);
    } catch (error) {
      throw new Error("cf could not list the versions of the Worker.", { cause: error });
    }
  },
});
