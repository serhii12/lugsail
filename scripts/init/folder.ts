import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { Refusal } from "./refusal.ts";

// Paths from the root of the project, with forward slashes.
export type Files = ReadonlyMap<string, string>;

const isPrivate = (path: string): boolean =>
  /^(?:\.env|\.dev\.vars)|\.(?:pem|key)$/u.test(basename(path));

// A link can point out of the project, so it is never read or written.
const isOwnFile = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

const read = (root: string, paths: ReadonlyArray<string>): Files =>
  new Map(
    paths
      .filter((path) => path !== "" && !isPrivate(path) && isOwnFile(join(root, path)))
      .toSorted()
      .map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );

const git = (root: string, ...args: ReadonlyArray<string>) => {
  const { status, stdout, stderr } = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: 64 * 1024 * 1024,
  });

  if (status === null) {
    throw new Refusal("This script needs Git to list the files. Install it first.");
  }

  return { status, stdout, stderr };
};

export const isInGit = (root: string): boolean =>
  git(root, "rev-parse", "--is-inside-work-tree").stdout === "true\n";

// Everything that .gitignore does not name. An empty repo elsewhere lets Git read those rules.
export const filesOnDisk = (root: string): Files => {
  const empty = mkdtempSync(join(tmpdir(), "init-git-"));

  try {
    git(empty, "init", "--quiet");

    const where = [`--git-dir=${join(empty, ".git")}`, `--work-tree=${root}`];
    const rules = ["--others", "--exclude-per-directory=.gitignore"];

    return read(root, git(root, ...where, "ls-files", "-z", ...rules).stdout.split("\0"));
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
};

// With Git, the tracked files. A folder that Git does not track yet counts as one without Git.
export const projectFiles = (root: string): Files => {
  const { status, stdout, stderr } = git(root, "ls-files", "-z");

  if (status !== 0 && (existsSync(join(root, ".git")) || !stderr.includes("not a git repo"))) {
    throw new Refusal(`Git could not read this folder. ${stderr.trim()}`);
  }

  if (stdout === "") {
    return filesOnDisk(root);
  }

  const changes = git(root, "status", "--porcelain", "--", ".").stdout;

  if (changes !== "") {
    throw new Refusal(
      `Commit or remove these changes first, so that you can undo this script:\n${changes.trimEnd()}`,
    );
  }

  return read(root, stdout.split("\0"));
};

export const refuseOtherFolder = (root: string): void => {
  const manifest = join(root, "package.json");
  const text = isOwnFile(manifest) ? readFileSync(manifest, "utf8") : "";
  const name = /^ {2}"name": "([^@"].*)"/mu.exec(text)?.[1];

  if (name !== undefined && name !== "lugsail") {
    throw new Refusal(
      `${root} is already named ${name}, and this script runs once. To start again, take a new copy of the template.`,
    );
  }

  if (name === undefined || !isOwnFile(join(root, "scripts/init.ts"))) {
    throw new Refusal(`${root} is not the root folder of the template. Go to that folder first.`);
  }
};
