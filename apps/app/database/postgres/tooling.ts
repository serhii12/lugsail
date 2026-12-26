import type { DatabaseTooling } from "../adapter.ts";
import { databaseFor } from "./binding.ts";
import { roleProblems } from "./deploy-checks.ts";
import { emptyIdProblems, hyperdriveProblems } from "./hyperdrive-check.ts";
import { dropDatabase, migratedDatabase } from "./local-databases.ts";
import { migrate, migrationFiles } from "./migrations.ts";
import { readOwnerUrl } from "./owner-url.ts";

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
    const owner = readOwnerUrl(env["DATABASE_OWNER_URL"]);

    const id = databaseFor("production").binding.id ?? "";
    const noId = emptyIdProblems(id);

    if (!owner.ok) {
      return [owner.problem, ...noId];
    }

    const problems = await Promise.all([
      roleProblems(owner.url, APP_ROLE),
      noId.length > 0 ? noId : hyperdriveProblems({ id, role: APP_ROLE, owner: owner.target }, env),
    ]);

    return problems.flat();
  },

  migrate: async () => {
    const owner = readOwnerUrl(process.env["DATABASE_OWNER_URL"]);

    if (!owner.ok) {
      throw new Error(owner.problem);
    }

    const applied = await migrate(owner.url, migrationFiles()).catch((error: Error) => {
      throw new Error(`With DATABASE_OWNER_URL: ${error.message}`);
    });

    console.log(applied.length === 0 ? "No new migrations." : `Applied ${applied.join(", ")}.`);
  },
};
