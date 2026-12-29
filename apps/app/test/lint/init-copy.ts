import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, expect } from "vite-plus/test";

export const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

export const newFolder = (): string => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "init-")));

  folders.push(folder);

  return folder;
};

export const git = (folder: string, ...args: ReadonlyArray<string>): string => {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
  // Git would tidy up in the background and change files while a test compares them.
  const quiet = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];

  const { status, stdout, stderr } = spawnSync("git", [...identity, ...quiet, ...args], {
    cwd: folder,
    encoding: "utf8",
  });

  expect({ status, stderr }).toMatchObject({ status: 0 });

  return stdout;
};

export const commit = (folder: string): void => {
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--no-gpg-sign", "--message", "Change");
};

export const templateFiles = (): ReadonlyArray<string> =>
  git(REPO, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter((path) => path !== "" && existsSync(join(REPO, path)));

export const cloneTemplate = (): string => {
  const clone = join(newFolder(), "template");

  for (const path of templateFiles()) {
    cpSync(join(REPO, path), join(clone, path));
  }

  git(clone, "init", "--quiet");
  commit(clone);

  return clone;
};

export const copyOf = (clone: string): string => {
  const copy = join(newFolder(), "template");

  cpSync(clone, copy, { recursive: true });
  // A copy has new dates, and Git would take every file as changed.
  git(copy, "update-index", "-q", "--refresh");

  return copy;
};

export const snapshot = (folder: string): ReadonlyMap<string, string> =>
  new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true }).flatMap((entry) => {
      const path = join(entry.parentPath, entry.name);

      return entry.isFile()
        ? [[path, `${statSync(path).mode} ${readFileSync(path, "base64")}`]]
        : [];
    }),
  );

export const textsIn = (folder: string): ReadonlyMap<string, string> =>
  new Map(
    git(folder, "ls-files", "-z", "--others", "--cached")
      .split("\0")
      .filter(Boolean)
      .map((path) => [path, readFileSync(join(folder, path), "utf8")]),
  );

// The input is closed, so a script that waits runs into the limit.
export const runInit = (
  clone: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = {},
) => {
  const { status, signal, error, stdout, stderr } = spawnSync(
    process.execPath,
    ["scripts/init.ts", ...args],
    {
      cwd: clone,
      encoding: "utf8",
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    },
  );

  return { status, signal, error, output: stdout + stderr };
};
