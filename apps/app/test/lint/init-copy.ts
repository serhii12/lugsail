import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { filesOnDisk } from "../../../../scripts/init/folder.ts";

export const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const folders: string[] = [];

// A folder of its own around each copy, because the script also writes beside the project.
export const copyTemplate = (): string => {
  const outer = realpathSync(mkdtempSync(join(tmpdir(), "init-")));

  folders.push(outer);

  for (const path of filesOnDisk(REPO).keys()) {
    cpSync(join(REPO, path), join(outer, "project", path));
  }

  return join(outer, "project");
};

export const removeCopies = (): void => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
};

// The input is closed, as for an agent or in CI. A script that waits runs into the limit.
export const runInit = (
  folder: string,
  args: ReadonlyArray<string>,
  script = "scripts/init.ts",
) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
    cwd: folder,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  });

  return { status, output: stdout + stderr };
};
