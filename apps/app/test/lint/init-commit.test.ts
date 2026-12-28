import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { cloneTemplate, git, newFolder, REPO, runInit } from "./init-copy.ts";

const clone = cloneTemplate();

const IDENTITY = ["-c", "user.name=test", "-c", "user.email=test@example.com"];

// As after an install, and before any other command.
const newProject = (on: string, database: string) => {
  const folder = join(newFolder(), "acme");
  const args = ["acme", "--on", on, "--db", database, "--to", folder, "--yes"];

  expect(runInit(clone, args)).toMatchObject({ status: 0 });

  for (const path of ["node_modules", "apps/app/node_modules"]) {
    symlinkSync(join(REPO, path), join(folder, path));
  }

  const vp = join(REPO, "node_modules/vite-plus/bin/vp");

  expect(spawnSync(process.execPath, [vp, "config"], { cwd: folder })).toMatchObject({ status: 0 });

  return {
    folder,
    types: join(folder, "apps/app/.cloudflare/types/index.d.ts"),
    // With the hook, as a person does it.
    commit: (...paths: ReadonlyArray<string>) => {
      git(folder, "add", ...paths);

      const { status, stdout, stderr } = spawnSync(
        "git",
        [...IDENTITY, "commit", "--no-gpg-sign", "--message", "x"],
        { cwd: folder, encoding: "utf8" },
      );

      return { status, output: stdout + stderr };
    },
  };
};

// Each file needs the generated types, where there are any.
it.each([
  ["cloudflare", "postgres", "apps/app/database/postgres/cloudflare/binding.ts"],
  ["cloudflare", "d1", "apps/app/database/d1/cloudflare/binding.ts"],
  ["own-server", "postgres", "apps/app/hosting/own-server/entry.ts"],
])(
  "lets a person commit first in a new project on %s with %s",
  (on, database, file) => {
    const { commit, types } = newProject(on, database);

    expect(existsSync(types)).toBe(false);
    expect(commit(file)).toMatchObject({ status: 0 });
    expect(existsSync(types)).toBe(on === "cloudflare");
  },
  60_000,
);

it("makes the types again only when they are gone", () => {
  const { commit, folder, types } = newProject("cloudflare", "d1");
  const config = "apps/app/cloudflare.config.ts";

  expect(commit(config)).toMatchObject({ status: 0 });

  // Not staged. The generator reads this file, so a commit passes only when nothing calls it.
  appendFileSync(join(folder, config), '\nthrow new Error("half done");\n');
  expect(commit("README.md")).toMatchObject({ status: 0 });

  git(folder, "checkout", "--quiet", config);
  rmSync(types);
  expect(commit("apps/app/database/d1/cloudflare/binding.ts")).toMatchObject({ status: 0 });
  expect(existsSync(types)).toBe(true);
}, 60_000);
