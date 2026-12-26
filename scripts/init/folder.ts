import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, matchesGlob } from "node:path";

import { Refusal } from "./refusal.ts";

// Paths from the root of the project, with forward slashes.
export type Files = ReadonlyMap<string, string>;

const isPrivate = (path: string): boolean =>
  /^(?:\.env|\.dev\.vars)|\.(?:pem|key)$/u.test(basename(path));

interface IgnoreRule {
  readonly glob: string;
  readonly folderOnly: boolean;
  readonly ignores: boolean;
}

const ignoreRulesOf = (root: string, folder: string): ReadonlyArray<IgnoreRule> => {
  const file = join(root, folder, ".gitignore");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];

  return lines
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const pattern = line.replace(/^!/u, "").replace(/\/$/u, "");
      const glob = pattern.includes("/") ? pattern.replace(/^\//u, "") : `**/${pattern}`;

      return {
        glob: folder + glob,
        folderOnly: line.endsWith("/"),
        ignores: !line.startsWith("!"),
      };
    });
};

const pathsOnDisk = (
  root: string,
  folder = "",
  inherited: ReadonlyArray<IgnoreRule> = [],
): ReadonlyArray<string> => {
  const rules = [...inherited, ...ignoreRulesOf(root, folder)];

  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = folder + entry.name;

    const rule = rules.findLast(
      ({ glob, folderOnly }) => (!folderOnly || entry.isDirectory()) && matchesGlob(path, glob),
    );

    if (entry.name === ".git" || entry.name === "node_modules" || rule?.ignores === true) {
      return [];
    }

    return entry.isDirectory() ? pathsOnDisk(root, `${path}/`, rules) : [path];
  });
};

// A link can point out of the project, so it is never read or written.
const isOwnFile = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

const read = (root: string, paths: ReadonlyArray<string>): Files =>
  new Map(
    paths
      .filter((path) => !isPrivate(path) && isOwnFile(join(root, path)))
      .toSorted()
      .map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );

// Everything that .gitignore does not name.
export const filesOnDisk = (root: string): Files => read(root, pathsOnDisk(root));

const git = (root: string, ...args: ReadonlyArray<string>) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });

export const isInGit = (root: string): boolean =>
  git(root, "rev-parse", "--is-inside-work-tree").stdout === "true\n";

// With Git, the tracked files. A folder that Git does not track yet counts as one without Git.
export const projectFiles = (root: string): Files => {
  const { stdout, stderr, status } = git(root, "ls-files", "-z");

  // With no Git installed, stderr is null.
  const hasNoGit = stderr === null || stderr.includes("not a git repository");

  if (status !== 0 && (!hasNoGit || existsSync(join(root, ".git")))) {
    throw new Refusal(`Git could not read this folder. ${stderr ?? "Is git installed?"}`.trim());
  }

  if (status !== 0 || stdout === "") {
    return filesOnDisk(root);
  }

  const changes = git(root, "status", "--porcelain", "--", ".").stdout;

  if (changes !== "") {
    throw new Refusal(
      `Commit or remove these changes first, so that you can undo this script:\n${changes.trimEnd()}`,
    );
  }

  return read(root, stdout.split("\0").filter(Boolean));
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
