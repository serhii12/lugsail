import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { docProblems } from "./doc-rules.ts";

const REPO = join(import.meta.dirname, "../../..");

// What `vp exec` finds.
export const PROGRAMS: ReadonlySet<string> = new Set(
  ["node_modules/.bin", "apps/app/node_modules/.bin"].flatMap((folder) =>
    readdirSync(join(REPO, folder)),
  ),
);

const main = (): void => {
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: REPO, encoding: "utf8" },
  )
    .split("\0")
    .filter((path) => path !== "")
    // Git also lists a file that is deleted, and a link to a folder.
    .filter((path) => statSync(join(REPO, path), { throwIfNoEntry: false })?.isFile() === true);

  const files = new Map(paths.map((path) => [path, readFileSync(join(REPO, path), "utf8")]));
  const problems = docProblems(files, PROGRAMS);

  if (problems.length > 0) {
    console.error(["The docs name or miss what has to exist:", ...problems].join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Every link, path, command and name in the docs exists.");
  }
};

if (import.meta.main) {
  main();
}
