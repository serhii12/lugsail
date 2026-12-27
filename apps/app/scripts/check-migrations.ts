import { readFileSync } from "node:fs";
import { join } from "node:path";

import { listMigrations, MIGRATIONS } from "../database/migration-files.ts";
// only: postgres
import { REFUSED_TYPES } from "../database/postgres/refused-types.ts";
// end
import { transactionProblems } from "../database/transaction-rules.ts";
import { compareWithBase } from "./migration-history.ts";
import { migrationProblems, type RefusedTypes } from "./migration-rules.ts";

const refusedTypes = new Map<string | undefined, RefusedTypes>();

// only: postgres
refusedTypes.set("postgres", REFUSED_TYPES);

// end
const problemsIn = (path: string): ReadonlyArray<string> => {
  const sql = readFileSync(join(MIGRATIONS, path), "utf8");

  return [
    ...transactionProblems(sql),
    ...migrationProblems(sql, refusedTypes.get(path.split("/")[0])),
  ].map((problem) => `${path}: ${problem}`);
};

const { paths, problems: misplaced } = listMigrations(MIGRATIONS);

// A misplaced entry can be a folder or a broken link, so nothing reads the files before that is right.
const { base, problems } =
  misplaced.length > 0
    ? { base: null, problems: misplaced }
    : compareWithBase(MIGRATIONS, paths, process.env);

const all = misplaced.length > 0 ? misplaced : [...paths.flatMap(problemsIn), ...problems];

if (paths.length === 0 || all.length > 0) {
  console.error(all.length === 0 ? "No migrations found." : all.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `${paths.length} migration files are safe for the running release, in one transaction. ${
      base === null
        ? "Git has no base branch to compare them with."
        : `The ones of ${base.slice(0, 12)} are unchanged, and new ones come last.`
    }`,
  );
}
