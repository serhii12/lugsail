import { checkMigrations } from "./migration-check.ts";

const { count, base, problems } = checkMigrations(process.env);

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `${count} migration files are safe for the running release, in one transaction. ${
      base === null
        ? "Git has no base branch to compare them with."
        : `The ones of ${base.slice(0, 12)} are unchanged, and new ones come last.`
    }`,
  );
}
