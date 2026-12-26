import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Paths from the root of the project, with forward slashes.
export type Files = ReadonlyMap<string, string>;

// In a Git worktree, .git is a file, so this holds for files too.
const SKIPPED = new Set([
  ".cloudflare",
  ".git",
  ".scratch",
  ".vitest",
  "coverage",
  "dist",
  "node_modules",
  "playwright-report",
  "test-results",
]);

const pathsIn = (root: string, folder: string): ReadonlyArray<string> =>
  readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = folder === "" ? entry.name : `${folder}/${entry.name}`;

    if (SKIPPED.has(entry.name)) {
      return [];
    }

    if (entry.isDirectory()) {
      return pathsIn(root, path);
    }

    return entry.isFile() ? [path] : [];
  });

export const readFiles = (root: string): Files =>
  new Map(
    pathsIn(root, "")
      .toSorted()
      .map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );
