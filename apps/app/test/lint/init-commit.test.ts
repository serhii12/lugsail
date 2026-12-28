import { spawnSync } from "node:child_process";
import { existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { cloneTemplate, git, newFolder, REPO, runInit } from "./init-copy.ts";

const clone = cloneTemplate();

const TYPES = "apps/app/.cloudflare/types/index.d.ts";

// Each file needs the generated types, where there are any.
it.each([
  ["cloudflare", "postgres", "apps/app/database/postgres/cloudflare/binding.ts"],
  ["cloudflare", "d1", "apps/app/database/d1/cloudflare/binding.ts"],
  ["own-server", "postgres", "apps/app/hosting/own-server/entry.ts"],
])(
  "lets a person commit first in a new project on %s with %s",
  (on, database, file) => {
    const folder = join(newFolder(), "acme");
    const args = ["acme", "--on", on, "--db", database, "--to", folder, "--yes"];

    expect(runInit(clone, args)).toMatchObject({ status: 0 });

    // In place of an install.
    for (const path of ["node_modules", "apps/app/node_modules"]) {
      symlinkSync(join(REPO, path), join(folder, path));
    }

    const vp = join(REPO, "node_modules/vite-plus/bin/vp");

    expect(spawnSync(process.execPath, [vp, "config"], { cwd: folder })).toMatchObject({
      status: 0,
    });
    expect(existsSync(join(folder, TYPES))).toBe(false);

    git(folder, "add", file);

    const { status, stdout, stderr } = spawnSync(
      "git",
      [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--no-gpg-sign",
        "-mx",
      ],
      { cwd: folder, encoding: "utf8" },
    );

    expect({ status, output: stdout + stderr }).toMatchObject({ status: 0 });
    expect(existsSync(join(folder, TYPES))).toBe(on === "cloudflare");
  },
  60_000,
);
