import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

import type { DatabaseDeploy } from "../../cloudflare.ts";
import { migrationFiles, MIGRATIONS_DIR, newestMigration } from "../migrations.ts";
import {
  CF,
  databaseProblems,
  idProblems,
  missingDatabase,
  missingMigrations,
  restorePoint,
} from "./deploy-checks.ts";

// Empty in GitHub for a secret that nobody set. `deploy:check` names the missing one.
const canAsk = (env: NodeJS.ProcessEnv): boolean =>
  Boolean(env["CLOUDFLARE_API_TOKEN"]) && Boolean(env["CLOUDFLARE_ACCOUNT_ID"]);

export const deployOf = (id: string): DatabaseDeploy => ({
  missing: missingDatabase(id),

  secrets: [],

  migrateTo: async (env) => {
    const files = migrationFiles().map(({ name }) => name);

    // Without an answer, nothing says that they ran. A new database has no list yet.
    const left =
      idProblems(id).length === 0 && missingDatabase(id) === undefined && canAsk(env)
        ? await missingMigrations(id, files, [], env).catch(() => files)
        : files;

    return left.length === 0 ? undefined : newestMigration();
  },

  deployProblems: async (env) => {
    if (missingDatabase(id) !== undefined) {
      return [];
    }

    const problems = idProblems(id);

    if (problems.length > 0) {
      return problems;
    }

    if (!canAsk(env)) {
      console.log(
        "Not checked: whether the D1 database exists. That needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
      );

      return [];
    }

    return databaseProblems(id, env);
  },

  migrate: async (env) => {
    const problem = missingDatabase(id)?.fix ?? idProblems(id)[0];

    if (problem !== undefined) {
      throw new Error(problem);
    }

    // Throws on a file that `cf` would leave out in silence.
    const expected = migrationFiles().map(({ name }) => name);

    console.log(
      `To undo these migrations, and every write after them, run in apps/app: vp exec cf d1 time-travel restore ${id} ${await restorePoint(id, env)}`,
    );

    const applying = spawn(
      CF,
      ["d1", "migrations", "apply", id, "--mode", "production", "--dir", MIGRATIONS_DIR],
      {
        cwd: join(import.meta.dirname, "../../.."),
        env: { ...process.env, ...env },
        stdio: "inherit",
      },
    );

    const [status] = await once(applying, "exit");

    if (status !== 0) {
      throw new Error("cf could not apply the D1 migrations.");
    }

    const missing = await missingMigrations(id, expected, [], env);

    if (missing.length > 0) {
      throw new Error(`The database does not have these migrations: ${missing.join(", ")}.`);
    }
  },
});
