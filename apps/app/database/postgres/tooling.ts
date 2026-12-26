import type { DatabaseTooling } from "../adapter.ts";
import { dropDatabase, migratedDatabase } from "./local-databases.ts";
import { migrate, migrationFiles } from "./migrations.ts";

export const tooling: DatabaseTooling = {
  prepare: async (mode) => {
    if (mode === "e2e") {
      await dropDatabase("lugsail_e2e");
    }

    await migratedDatabase(`lugsail_${mode}`);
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
