import { readFileSync } from "node:fs";
import { join } from "node:path";

import { transactionProblems } from "../database/transaction-rules.ts";
import { migrationPaths } from "./migration-files.ts";
import { compareWithBase } from "./migration-history.ts";
import { destructiveStatements, nameProblems, strictStatements } from "./migration-rules.ts";

const FOLDER = join(import.meta.dirname, "../migrations");
const REASON = "put `-- allow: <reason>` above the statement";

const files = migrationPaths(FOLDER);

const problemsIn = (path: string): ReadonlyArray<string> => {
  const sql = readFileSync(join(FOLDER, path), "utf8");

  return [
    ...nameProblems(path.slice(path.indexOf("/") + 1)),
    ...transactionProblems(sql),
    ...destructiveStatements(sql).map(
      (statement) =>
        `${statement}: migrations only add. Change or remove in a later release, after no code uses the old form, and ${REASON}.`,
    ),
    ...strictStatements(sql).map((problem) => `${problem} If it is safe, ${REASON}.`),
  ].map((problem) => `${path}: ${problem}`);
};

const { base, problems: history } = compareWithBase(FOLDER, process.env);
const problems = [...files.flatMap(problemsIn), ...history];

if (files.length === 0 || problems.length > 0) {
  console.error(files.length === 0 ? "No migrations found." : problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `${files.length} migration files only add, in one transaction. ${
      base === null
        ? "Git has no base branch to compare them with."
        : `The ones of ${base.slice(0, 12)} are unchanged, and new ones come last.`
    }`,
  );
}
