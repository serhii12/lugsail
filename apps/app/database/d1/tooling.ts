import { rmSync } from "node:fs";
import { join } from "node:path";

import { localStatePath } from "../../hosting/cloudflare/state.ts";
import type { DatabaseTooling } from "../adapter.ts";
import { databaseFor } from "./cloudflare/binding.ts";
import { openLocalD1 } from "./local.ts";
import { applyMigrations, migrationFiles } from "./migrations.ts";

const APP_DIR = join(import.meta.dirname, "../..");

export const tooling: DatabaseTooling = {
  prepare: async (mode) => {
    const state = join(APP_DIR, localStatePath(mode));

    if (mode === "e2e") {
      rmSync(state, { recursive: true, force: true });
    }

    // The Cloudflare Vite plugin adds "v3" to the path that it gets.
    const { id = "" } = databaseFor(mode).binding;
    const { db, dispose } = await openLocalD1(id, join(state, "v3"));

    try {
      await applyMigrations(db, migrationFiles());
    } finally {
      await dispose();
    }
  },
};
