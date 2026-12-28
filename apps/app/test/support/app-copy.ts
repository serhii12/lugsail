import { cpSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const APP = join(import.meta.dirname, "../..");

const PARTS = [
  "scripts",
  "database",
  "hosting",
  "migrations",
  "src",
  // only: cloudflare
  "cloudflare.config.ts",
  // end
  "settings.ts",
  "package.json",
];

// A lint test puts such a file into src/ for a moment. It can be gone again before it is copied.
const isPlanted = (path: string): boolean => basename(path).startsWith("-planted-");

// What the deploy check reads, in a folder of its own, so that a test can change it. The test removes it.
export const copyApp = (): string => {
  const app = mkdtempSync(join(tmpdir(), "deploy-check-"));

  for (const part of PARTS) {
    cpSync(join(APP, part), join(app, part), {
      recursive: true,
      filter: (source) => !isPlanted(source),
    });
  }

  symlinkSync(join(APP, "node_modules"), join(app, "node_modules"));

  return app;
};
