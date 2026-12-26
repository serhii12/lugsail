import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

// Every file below the folder, such as <database>/0001_init.sql. Hidden files are the editor's or the system's.
export const migrationPaths = (folder: string): ReadonlyArray<string> =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .toSorted();
