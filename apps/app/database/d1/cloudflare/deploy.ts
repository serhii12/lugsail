import { spawnSync } from "node:child_process";
import { join } from "node:path";

import type { DatabaseDeploy } from "../../cloudflare.ts";
import { migrationFiles, MIGRATIONS_DIR } from "../migrations.ts";
import { databaseFor } from "./binding.ts";
import { idProblems } from "./deploy-checks.ts";

const productionId = databaseFor("production").binding.id ?? "";

export const deploy: DatabaseDeploy = {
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
      { cwd: join(import.meta.dirname, "../../.."), stdio: "inherit" },
    );

    if (status !== 0) {
      throw new Error("cf could not apply the D1 migrations.");
    }
  },
};
