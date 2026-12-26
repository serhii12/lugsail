import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { compareWithBase } from "../../scripts/migration-history.ts";

let repo: string;

const git = (...args: ReadonlyArray<string>): string =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...args],
    // A hook sets GIT_DIR, and that would point these commands at the real repo.
    { cwd: repo, encoding: "utf8", env: { PATH: process.env["PATH"], HOME: repo }, stdio: "pipe" },
  ).trim();

const folder = (): string => join(repo, "migrations");

const write = (path: string, sql = `-- ${path}`): void => writeFileSync(join(folder(), path), sql);

const commit = (): string => {
  git("add", "--all");
  git("commit", "--quiet", "--message", "x");

  return git("rev-parse", "HEAD");
};

const compare = (env: NodeJS.ProcessEnv = {}) =>
  compareWithBase(folder(), globSync("*/*", { cwd: folder() }), env);

const problems = (env?: NodeJS.ProcessEnv): string => compare(env).problems.join("\n");

// `origin/main` has 0001 and 0003 for each database, and the branch starts there.
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "migration-history-"));
  git("init", "--quiet", "--initial-branch=main");
  git("remote", "add", "origin", "https://git.invalid/x.git");

  for (const database of ["one", "two"]) {
    mkdirSync(join(folder(), database), { recursive: true });
    write(`${database}/0001_init.sql`);
    write(`${database}/0003_more.sql`);
  }

  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "--quiet", "--create", "feature");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

it("accepts a new file that comes last, committed or not", () => {
  write("one/0004_next.sql");
  expect(problems()).toBe("");
  commit();
  expect(problems()).toBe("");
});

it("refuses a new file that comes before one on the base branch", () => {
  write("one/0002_late.sql");
  commit();

  expect(problems()).toContain("one/0002_late.sql comes before 0003_more.sql");
});

it("refuses a number that is taken, on the base branch or by another new file", () => {
  write("one/0003_again.sql");
  write("two/0004_a.sql");
  write("two/0004_b.sql");

  expect(problems()).toContain("one/0003_again.sql has the same number as 0003_more.sql");
  expect(problems()).toContain("two/0004_b.sql has the same number as 0004_a.sql");
});

it("refuses an edit and a removal of a file on the base branch", () => {
  write("one/0001_init.sql", "-- edited");
  rmSync(join(folder(), "two/0001_init.sql"));
  commit();

  expect(problems()).toContain("one/0001_init.sql changed");
  expect(problems()).toContain("two/0001_init.sql is gone");
});

it("compares with the newest base, but does not ask a branch for files that it never had", () => {
  write("one/0004_ours.sql");
  commit();
  git("switch", "--quiet", "main");
  write("one/0005_theirs.sql");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "--quiet", "feature");

  expect(problems()).toContain("one/0004_ours.sql comes before 0005_theirs.sql");
  expect(problems()).not.toContain("is gone");
});

it("compares a push to main with the commit before it, because origin/main has moved too", () => {
  const before = git("rev-parse", "HEAD");
  const event = join(repo, ".git/event.json");

  write("one/0001_init.sql", "-- edited");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(event, JSON.stringify({ before }));

  const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: event };

  expect(problems(env)).toContain("one/0001_init.sql changed");
});

it("passes and says so with nothing to compare, but fails in CI when the base was not fetched", () => {
  expect(problems({ GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "release" })).toContain(
    "fetch-depth: 0",
  );

  git("remote", "remove", "origin");
  expect(compare()).toEqual({ base: null, problems: [] });
});

it("fails when a Git command fails, because it then knows nothing about the files", () => {
  const tree = git("rev-parse", "origin/main^{tree}");

  write("one/0001_init.sql", "-- edited");
  rmSync(join(repo, ".git/objects", tree.slice(0, 2), tree.slice(2)));

  expect(problems()).toContain("git ls-tree");

  rmSync(join(repo, ".git"), { recursive: true });
  expect(problems()).toContain("git remote");
});
