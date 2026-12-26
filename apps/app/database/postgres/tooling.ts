import type { DatabaseTooling } from "../adapter.ts";
import { databaseFor } from "./binding.ts";
import { hyperdriveProblems, roleProblems } from "./deploy-checks.ts";
import { dropDatabase, migratedDatabase } from "./local-databases.ts";
import { migrate, migrationFiles } from "./migrations.ts";

// Every migration grants to this role.
const APP_ROLE = "lugsail_app";

export const tooling: DatabaseTooling = {
  prepare: async (mode) => {
    if (mode === "e2e") {
      await dropDatabase("lugsail_e2e");
    }

    await migratedDatabase(`lugsail_${mode}`);
  },

  deployProblems: async (env) => {
    const url = env["DATABASE_OWNER_URL"] ?? "";
    const { id } = databaseFor("production").binding;

    const problems = await Promise.all([
      url === ""
        ? ["DATABASE_OWNER_URL has no value. Set it to the owner role's direct connection string."]
        : roleProblems(url, APP_ROLE),
      hyperdriveProblems(id ?? "", APP_ROLE, env),
    ]);

    return problems.flat();
  },

  migrate: async () => {
    const url = process.env["DATABASE_OWNER_URL"];

    if (url === undefined || url === "") {
      throw new Error("Set DATABASE_OWNER_URL to the owner role's direct connection string.");
    }

    const applied = await migrate(url, migrationFiles());

    console.log(applied.length === 0 ? "No new migrations." : `Applied ${applied.join(", ")}.`);
  },
};
