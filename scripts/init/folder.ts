import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Refusal } from "./refusal.ts";

const git = (root: string, ...args: ReadonlyArray<string>) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8" });

export const hasGit = (root: string): boolean => existsSync(join(root, ".git"));

const refuseUnsavedChanges = (root: string): void => {
  const { status, stdout, stderr } = git(root, "status", "--porcelain");

  if (status !== 0) {
    throw new Refusal(`Git could not read this folder. ${stderr ?? "Is git installed?"}`.trim());
  }

  // Before the first commit, every file is new and there is no version to go back to.
  const hasCommit = git(root, "rev-parse", "--verify", "--quiet", "HEAD").status === 0;

  if (hasCommit && stdout !== "") {
    throw new Refusal(
      `Commit or remove these changes first, so that you can undo this script:\n${stdout.trimEnd()}`,
    );
  }
};

export const refuseUnfitFolder = (root: string): void => {
  const manifest = readFileSync(join(root, "package.json"), "utf8");
  const [, name = "something else"] = /^ {2}"name": "(.*)"/mu.exec(manifest) ?? [];

  if (name !== "lugsail") {
    throw new Refusal(
      `This script runs once, and this project is already named ${name}. To start again, take a new copy of the template.`,
    );
  }

  if (hasGit(root)) {
    refuseUnsavedChanges(root);
  }
};
