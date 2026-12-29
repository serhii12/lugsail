import { join } from "node:path";

import type { Context } from "vite-plus/lint/plugins";

const slashed = (path: string): string => path.replaceAll("\\", "/");

const folderOf = (path: string): string => slashed(path).replace(/\/+$/u, "");

const ROOT = folderOf(join(import.meta.dirname, "../.."));

// The linter can start in a folder of the project, so its cwd is the root only for files elsewhere,
// such as those of a test.
export const projectPath = ({ filename, cwd }: Pick<Context, "filename" | "cwd">): string => {
  const file = slashed(filename);
  const root = [ROOT, folderOf(cwd)].find((folder) => file.startsWith(`${folder}/`));

  return root === undefined ? file : file.slice(root.length + 1);
};
