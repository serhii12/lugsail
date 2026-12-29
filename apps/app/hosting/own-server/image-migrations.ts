import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { MigrationFile } from "../../database/migration-files.ts";
import { byNumber } from "../../database/migration-order.ts";

export const imageMigrations = (folder: string): ReadonlyArray<MigrationFile> =>
  readdirSync(folder)
    .toSorted(byNumber)
    .map((name) => ({ name, sql: readFileSync(join(folder, name), "utf8") }));
