import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../../../..");

// The template keeps these files in a folder of their own. A project has them at its root.
const FOLDER = existsSync(join(ROOT, "own-server")) ? join(ROOT, "own-server") : ROOT;

export const kitFile = (path: string): string => readFileSync(join(FOLDER, path), "utf8");

export const rootFile = (path: string): string => readFileSync(join(ROOT, path), "utf8");
