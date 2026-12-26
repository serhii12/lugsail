import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { destructiveStatements } from "./migration-rules.ts";

const files = globSync(join(import.meta.dirname, "../migrations/**/*.sql"));

const problems = files.flatMap((file) =>
  destructiveStatements(readFileSync(file, "utf8")).map((statement) => `${file}: ${statement}`),
);

if (files.length === 0 || problems.length > 0) {
  console.error(
    [
      ...problems,
      files.length === 0
        ? "No migrations found."
        : "Migrations only add. Drop or rename in a later release, after no code uses the old name, and put `-- allow: <reason>` above the statement.",
    ].join("\n"),
  );
  process.exitCode = 1;
} else {
  console.log(`${files.length} migration files only add.`);
}
