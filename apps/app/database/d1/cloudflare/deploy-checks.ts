import { Schema } from "effect";

import { askCf } from "../../../hosting/cloudflare/cf.ts";
import type { Values } from "../../../hosting/deploy.ts";
import type { Missing } from "../../cloudflare.ts";

// A person pastes it into a shell. A new database can have an empty one.
const Bookmark = Schema.String.check(Schema.isPattern(/^[0-9A-Za-z][\w-]*$/u));

const decodeBookmark = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ bookmark: Bookmark })),
);

const decodeDatabase = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ uuid: Schema.String })),
);

const decodeRows = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Tuple([
      Schema.Struct({
        success: Schema.Literal(true),
        results: Schema.Struct({ rows: Schema.Array(Schema.Tuple([Schema.String])) }),
      }),
    ]),
  ),
);

type AskCf = typeof askCf;

const ask = (values: Values, args: ReadonlyArray<string>, run: AskCf = askCf): Promise<string> =>
  run(values, ["d1", ...args]);

// The value before a database exists.
const PLACEHOLDER = "00000000-0000-0000-0000-000000000000";

// Any other value is a mistake: a release that took it for "none yet" would make a second database.
export const missingDatabase = (id: string): Missing | undefined =>
  id === PLACEHOLDER
    ? {
        what: "D1 database",
        fix: "The production D1 ID is empty. Run `vp run deploy` on your own machine to make the database, then commit database/d1/cloudflare/made.json.",
      }
    : undefined;

// Of a database that exists.
export const DatabaseId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u),
  Schema.makeFilter((id) => id !== PLACEHOLDER),
);

const isDatabaseId = Schema.is(DatabaseId);

// The file can hold any JSON, whatever the type says.
export const idProblems = (id: string): ReadonlyArray<string> =>
  isDatabaseId(id)
    ? []
    : [
        "The production D1 ID is not a real one. Put the ID of the database in database/d1/cloudflare/made.json.",
      ];

export const databaseProblems = async (
  id: string,
  env: Values,
  run: AskCf = askCf,
): Promise<ReadonlyArray<string>> => {
  const found = await ask(env, ["get", id], run)
    .then((answer) => decodeDatabase(answer).uuid === id)
    .catch(() => false);

  return found
    ? []
    : [`cf could not read the D1 database ${id}. Check the ID, and give the API token D1 Write.`];
};

const UNREADABLE = "cf could not read the list of migrations that the database has.";

// The files that ran, oldest first. A new database has no table for them, and only its own list of tables
// can say so: an error can also mean that the token may not look. `where` holds the options of `cf` for a
// local database.
export const appliedMigrations = async (
  id: string,
  values: Values,
  where: ReadonlyArray<string> = [],
  run: AskCf = askCf,
): Promise<ReadonlyArray<string>> => {
  const read = async (query: string): Promise<ReadonlyArray<string>> => {
    const [{ results }] = decodeRows(await ask(values, ["raw", id, "--sql", query, ...where], run));

    return results.rows.flat();
  };

  try {
    const tables = await read(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'",
    );

    return tables.length === 0 ? [] : await read("SELECT name FROM d1_migrations ORDER BY id");
  } catch {
    throw new Error(UNREADABLE);
  }
};

// `cf d1 migrations apply` can exit with 0 after a file failed, so the database itself has to say what ran.
export const missingMigrations = async (
  id: string,
  expected: ReadonlyArray<string>,
  where: ReadonlyArray<string> = [],
  options: { readonly values?: Values; readonly ask?: AskCf } = {},
): Promise<ReadonlyArray<string>> => {
  const applied = new Set(await appliedMigrations(id, options.values ?? {}, where, options.ask));

  return expected.filter((name) => !applied.has(name));
};

// The options of `cf d1 time-travel restore` that bring back the database of this moment.
export const restorePoint = async (
  id: string,
  env: Values,
  run: AskCf = askCf,
): Promise<string> => {
  const now = new Date().toISOString();

  try {
    return `--bookmark ${decodeBookmark(await ask(env, ["time-travel", "get-bookmark", id], run)).bookmark}`;
  } catch {
    return `--timestamp ${now}`;
  }
};
