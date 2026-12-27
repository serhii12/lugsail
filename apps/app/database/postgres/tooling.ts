import type { DatabaseTooling } from "../adapter.ts";
import { dropDatabase, migratedDatabase } from "./local-databases.ts";

export const tooling: DatabaseTooling = {
  prepare: async (mode) => {
    if (mode === "e2e") {
      await dropDatabase("lugsail_e2e");
    }

    await migratedDatabase(`lugsail_${mode}`);
  },
};
