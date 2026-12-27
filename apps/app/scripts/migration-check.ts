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

interface MigrationCheck {
  readonly count: number;
  // The commit that the files were compared with, or null when Git has none.
  readonly base: string | null;
  readonly problems: ReadonlyArray<string>;
}

// Whether the release that runs now can bear every migration file. `check:migrations` asks it for a pull
// request, and a deploy asks it again, because the commit of a deploy need not have had one.
export const checkMigrations = (env: NodeJS.ProcessEnv): MigrationCheck => {
  const { paths, problems: misplaced } = listMigrations(MIGRATIONS);

  // A misplaced entry can be a folder or a broken link, so nothing reads the files before that is right.
  if (misplaced.length > 0) {
    return { count: paths.length, base: null, problems: misplaced };
  }

  const { base, problems } = compareWithBase(MIGRATIONS, paths, env);

  return {
    count: paths.length,
    base,
    problems:
      paths.length === 0 ? ["No migrations found."] : [...paths.flatMap(problemsIn), ...problems],
  };
};
