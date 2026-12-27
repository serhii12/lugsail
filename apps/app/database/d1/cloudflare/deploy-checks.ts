import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { Schema } from "effect";

import type { Missing } from "../../cloudflare.ts";

export const CF = join(import.meta.dirname, "../../../node_modules/.bin/cf");

// A person pastes it into a shell. A new database can have an empty one.
const Bookmark = Schema.String.check(Schema.isPattern(/^[0-9A-Za-z][\w-]*$/u));

const decodeBookmark = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ bookmark: Bookmark })),
);

const decodeDatabase = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ uuid: Schema.String })),
);

const decodeApplied = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Tuple([
      Schema.Struct({
        success: Schema.Literal(true),
        results: Schema.Struct({ rows: Schema.Array(Schema.Tuple([Schema.String])) }),
      }),
    ]),
  ),
);

const ask = async (env: NodeJS.ProcessEnv, ...args: ReadonlyArray<string>): Promise<string> => {
  const { stdout } = await promisify(execFile)(CF, ["d1", ...args], {
    env: { ...process.env, ...env },
    timeout: 30_000,
  });

  return stdout;
};

// All zeros is the value before a database exists.
export const missingDatabase = (id: string): Missing | undefined =>
  /^[0\s-]*$/u.test(id)
    ? {
        what: "D1 database",
        fix: "The production D1 ID is empty. Create the database, then put its ID in database/d1/cloudflare/made.json.",
      }
    : undefined;

export const idProblems = (id: string): ReadonlyArray<string> =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id)
    ? []
    : [
        "The production D1 ID is not a real one. Put the ID of the database in database/d1/cloudflare/made.json.",
      ];

export const databaseProblems = async (
  id: string,
  env: NodeJS.ProcessEnv,
): Promise<ReadonlyArray<string>> => {
  const found = await ask(env, "get", id)
    .then((answer) => decodeDatabase(answer).uuid === id)
    .catch(() => false);

  return found
    ? []
    : [`cf could not read the D1 database ${id}. Check the ID, and give the API token D1 Write.`];
};

// `cf d1 migrations apply` can exit with 0 after a file failed, so the database itself has to say what ran.
// `where` holds the options of `cf` for a local database.
export const missingMigrations = async (
  id: string,
  expected: ReadonlyArray<string>,
  where: ReadonlyArray<string> = [],
  env: NodeJS.ProcessEnv = {},
): Promise<ReadonlyArray<string>> => {
  const query = "SELECT name FROM d1_migrations ORDER BY id";

  try {
    const [{ results }] = decodeApplied(await ask(env, "raw", id, "--sql", query, ...where));
    const applied = new Set(results.rows.flat());

    return expected.filter((name) => !applied.has(name));
  } catch {
    throw new Error("cf could not read the list of migrations that the database has.");
  }
};

// The options of `cf d1 time-travel restore` that bring back the database of this moment.
export const restorePoint = async (id: string, env: NodeJS.ProcessEnv): Promise<string> => {
  const now = new Date().toISOString();

  try {
    return `--bookmark ${decodeBookmark(await ask(env, "time-travel", "get-bookmark", id)).bookmark}`;
  } catch {
    return `--timestamp ${now}`;
  }
};
