import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { type DatabaseTooling, localStatePath } from "../adapter.ts";
import { databaseFor } from "./binding.ts";
import { idProblems } from "./deploy-checks.ts";
import { openLocalD1 } from "./local.ts";
import { applyMigrations, MIGRATIONS_DIR, migrationFiles } from "./migrations.ts";

const APP_DIR = join(import.meta.dirname, "../..");

const productionId = databaseFor("production").binding.id ?? "";

export const tooling: DatabaseTooling = {
  prepare: async (mode) => {
    const state = join(APP_DIR, localStatePath(mode));

    if (mode === "e2e") {
      rmSync(state, { recursive: true, force: true });
    }

    // The Cloudflare Vite plugin adds "v3" to the path it is given.
    const { id = "" } = databaseFor(mode).binding;
    const { db, dispose } = await openLocalD1(id, join(state, "v3"));

    try {
      await applyMigrations(db, migrationFiles());
    } finally {
      await dispose();
    }
  },

  deployProblems: () => Promise.resolve(idProblems(productionId)),

  migrate: async () => {
    const [problem] = idProblems(productionId);

    if (problem !== undefined) {
      throw new Error(problem);
    }

    // Throws on a file that `cf` would leave out in silence.
    migrationFiles();

    const { status } = spawnSync(
      "cf",
      ["d1", "migrations", "apply", productionId, "--mode", "production", "--dir", MIGRATIONS_DIR],
      { cwd: APP_DIR, stdio: "inherit" },
    );

    if (status !== 0) {
      throw new Error("cf could not apply the D1 migrations.");
    }
  },
};
