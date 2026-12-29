import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../../../..");

const FOLDER = existsSync(join(ROOT, "own-server")) ? join(ROOT, "own-server") : ROOT;

export const isKitFile = (path: string): boolean => existsSync(join(FOLDER, path));

export const kitFile = (path: string): string => readFileSync(join(FOLDER, path), "utf8");

export const rootFile = (path: string): string => readFileSync(join(ROOT, path), "utf8");
