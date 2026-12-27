import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { Schema } from "effect";

export const CF = join(import.meta.dirname, "../../../node_modules/.bin/cf");

const decodeBookmark = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ bookmark: Schema.String })),
);

const ask = async (env: NodeJS.ProcessEnv, ...args: ReadonlyArray<string>): Promise<string> => {
  const { stdout } = await promisify(execFile)(CF, ["d1", ...args], {
    env: { ...process.env, ...env },
    timeout: 30_000,
  });

  return stdout;
};

// A UUID that is not all zeros, which is the value before a database exists.
const REAL_ID = /^(?=.*[1-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export const idProblems = (id: string): ReadonlyArray<string> =>
  REAL_ID.test(id)
    ? []
    : [
        "The production D1 ID is not a real one. Create the database, then put its ID in database/d1/cloudflare/binding.ts.",
      ];

export const databaseProblems = async (
  id: string,
  env: NodeJS.ProcessEnv,
): Promise<ReadonlyArray<string>> => {
  try {
    await ask(env, "get", id);

    return [];
  } catch {
    return [
      `cf could not read the D1 database ${id}. Check the ID, and give the API token D1 Write.`,
    ];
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
