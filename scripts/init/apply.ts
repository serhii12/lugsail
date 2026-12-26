import { readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Plan } from "./plan.ts";

const removeEmptyFolders = (root: string, folder: string): void => {
  if (folder !== "." && readdirSync(join(root, folder)).length === 0) {
    rmdirSync(join(root, folder));
    removeEmptyFolders(root, dirname(folder));
  }
};

const isRootManifest = (path: string): number => Number(path === "package.json");

export const applyPlan = (root: string, { edits, deletions }: Plan): void => {
  // The name in the root package.json tells a later run that this one started, so it goes first.
  const ordered = [...edits].toSorted(([a], [b]) => isRootManifest(b) - isRootManifest(a));

  for (const [path, text] of ordered) {
    writeFileSync(join(root, path), text);
  }

  for (const path of deletions) {
    rmSync(join(root, path));
    removeEmptyFolders(root, dirname(path));
  }
};
