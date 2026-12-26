import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { transactionProblems } from "../database/transaction-rules.ts";
import { destructiveStatements } from "./migration-rules.ts";

const files = globSync(join(import.meta.dirname, "../migrations/**/*.sql"));

const problems = files.flatMap((file) => {
  const sql = readFileSync(file, "utf8");

  return [
    ...transactionProblems(sql),
    ...destructiveStatements(sql).map(
      (statement) =>
        `${statement}: migrations only add. Drop or rename in a later release, after no code uses the old name, and put \`-- allow: <reason>\` above the statement.`,
    ),
  ].map((problem) => `${file}: ${problem}`);
});

if (files.length === 0 || problems.length > 0) {
  console.error(files.length === 0 ? "No migrations found." : problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`${files.length} migration files only add, in one transaction.`);
}
