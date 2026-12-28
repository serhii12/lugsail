import { spawnSync } from "node:child_process";

import { childEnv } from "./cf.ts";
import type { Version } from "./deploy/cloud.ts";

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

const addedSince = (
  folder: string,
  commit: string,
  live: string | undefined,
): ReadonlyArray<string> | undefined => {
  if (live === undefined) {
    return undefined;
  }

  const how = ["--name-only", "--no-renames", "--diff-filter=A", "--relative", "--end-of-options"];

  return git(folder, "diff", ...how, commit, live, "--", "migrations")
    ?.split("\n")
    .filter((path) => path !== "");
};

// The migration files that a live version has and this commit does not. Undefined when Git cannot tell,
// such as for a live version with no commit, or a commit that was never fetched.
export const newerMigrations = (
  folder: string,
  commit: string,
  live: ReadonlyArray<Version>,
): ReadonlyArray<string> | undefined => {
  const added = live.map((version) => addedSince(folder, commit, version.commit));

  return added.includes(undefined)
    ? undefined
    : [...new Set(added.flatMap((paths) => paths ?? []))].toSorted();
};
