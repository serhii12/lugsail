import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";

import { expect, it } from "vite-plus/test";

import { HASHED_FILE } from "../../hosting/headers.ts";

const problemsIn = (folder: string): ReadonlyArray<string> =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((name) => HASHED_FILE.test(name))
    .map(
      (name) =>
        `Rename public/${name}. The end of its name looks like the hash of a built file, so a browser can keep it for a year and miss each change.`,
    );

it("no file in public/ has a name that looks like it has a hash", () => {
  const folder = join(import.meta.dirname, "../../public");

  expect(existsSync(folder) ? problemsIn(folder) : []).toEqual([]);
});

it("finds such a name in any folder of the built files, and says to rename it", () => {
  const folder = mkdtempSync(join(tmpdir(), "public-"));

  try {
    for (const name of [
      "site/manual-calendar.js",
      "assets/deep/team-portrait.png",
      "site/calendar.js",
      "manual-calendar.js",
    ]) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), "");
    }

    expect(problemsIn(folder).toSorted()).toEqual([
      expect.stringContaining("Rename public/assets/deep/team-portrait.png."),
      expect.stringContaining("Rename public/site/manual-calendar.js."),
    ]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
