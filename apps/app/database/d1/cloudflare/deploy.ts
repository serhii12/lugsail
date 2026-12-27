import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

import type { DatabaseDeploy } from "../../cloudflare.ts";
import { migrationFiles, MIGRATIONS_DIR } from "../migrations.ts";
import { databaseFor } from "./binding.ts";
import {
  CF,
  databaseProblems,
  idProblems,
  missingMigrations,
  restorePoint,
} from "./deploy-checks.ts";

export const deployOf = (id: string): DatabaseDeploy => ({
  deployProblems: async (env) => {
    const problems = idProblems(id);

    if (problems.length > 0) {
      return problems;
    }

    // Empty in GitHub for a secret that nobody set. `deploy:check` names the missing one.
    if (!env["CLOUDFLARE_API_TOKEN"] || !env["CLOUDFLARE_ACCOUNT_ID"]) {
      console.log(
        "Not checked: whether the D1 database exists. That needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
      );

      return [];
    }

    return databaseProblems(id, env);
  },

  migrate: async () => {
    const [problem] = idProblems(id);

    if (problem !== undefined) {
      throw new Error(problem);
    }

    // Throws on a file that `cf` would leave out in silence.
    const expected = migrationFiles().map(({ name }) => name);

    console.log(
      `To undo these migrations, and every write after them, run in apps/app: vp exec cf d1 time-travel restore ${id} ${await restorePoint(id, process.env)}`,
    );

    const applying = spawn(
      CF,
      ["d1", "migrations", "apply", id, "--mode", "production", "--dir", MIGRATIONS_DIR],
      { cwd: join(import.meta.dirname, "../../.."), stdio: "inherit" },
    );

    const [status] = await once(applying, "exit");

    if (status !== 0) {
      throw new Error("cf could not apply the D1 migrations.");
    }

    const missing = await missingMigrations(id, expected);

    if (missing.length > 0) {
      throw new Error(`The database does not have these migrations: ${missing.join(", ")}.`);
    }
  },
});

export const deploy = deployOf(databaseFor("production").binding.id ?? "");
