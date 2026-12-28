import { spawnSync } from "node:child_process";

import { childEnv } from "./cf.ts";

// Undefined when Git says no.
const git = (folder: string, ...args: ReadonlyArray<string>): string | undefined => {
  const { status, stdout } = spawnSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: childEnv({}),
  });

  return status === 0 ? stdout.trim() : undefined;
};

// The full commit, or the text as it was typed when Git does not know it.
export const fullCommit = (folder: string, typed: string): string =>
  git(folder, "rev-parse", "--verify", "--quiet", `${typed}^{commit}`) ?? typed;

// The migration files that the checked-out commit has and this one does not. Undefined when Git cannot
// tell, such as for a commit that was never fetched.
export const newerMigrations = (
  folder: string,
  commit: string,
): ReadonlyArray<string> | undefined =>
  git(
    folder,
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=A",
    "--relative",
    commit,
    "HEAD",
    "--",
    "migrations",
  )
    ?.split("\n")
    .filter((path) => path !== "");
