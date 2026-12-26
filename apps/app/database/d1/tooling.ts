import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { type DatabaseTooling, localStatePath } from "../adapter.ts";
import { openLocalD1 } from "./local.ts";
import { applyMigrations, MIGRATIONS_DIR, migrationFiles } from "./migrations.ts";

const APP_DIR = join(import.meta.dirname, "../..");

export const tooling: DatabaseTooling = {
  prepare: async (mode) => {
    const state = join(APP_DIR, localStatePath(mode));

    if (mode === "e2e") {
      rmSync(state, { recursive: true, force: true });
    }

    // The Cloudflare Vite plugin adds "v3" to the path it is given.
    const { db, dispose } = await openLocalD1(`lugsail-${mode}-db`, join(state, "v3"));

    try {
      await applyMigrations(db, migrationFiles());
    } finally {
      await dispose();
    }
  },

  deployProblems: (env) =>
    Promise.resolve(
      (env["D1_DATABASE_ID"] ?? "") === ""
        ? ["D1_DATABASE_ID has no value. Set it to the ID of the production database."]
        : [],
    ),

  migrate: async () => {
    const id = process.env["D1_DATABASE_ID"];

    if (id === undefined || id === "") {
      throw new Error("Set D1_DATABASE_ID to the ID of the production database.");
    }

    const { status } = spawnSync(
      "cf",
      ["d1", "migrations", "apply", id, "--mode", "production", "--dir", MIGRATIONS_DIR],
      { cwd: APP_DIR, stdio: "inherit" },
    );

    if (status !== 0) {
      throw new Error("cf could not apply the D1 migrations.");
    }
  },
};
