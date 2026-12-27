import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { host } from "#hosting/build";

const APP_DIR = join(import.meta.dirname, "..");

const readJson = (path: string) => JSON.parse(readFileSync(join(APP_DIR, path), "utf8"));

test("the server carries the database adapter that package.json picks, and no other", () => {
  const picked = readJson("package.json").imports["#database/*"].split("/")[2];

  const bundle = globSync(join(APP_DIR, host.output.server, "**/*.js"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");

  const adapters = globSync("database/*/adapter.json", { cwd: APP_DIR }).map((path) => {
    const marks: ReadonlyArray<string> = readJson(path).inServer;
    const found = marks.filter((mark) => bundle.includes(mark));

    return { name: path.split("/")[1], found: found.length, of: marks.length };
  });

  expect(adapters.find(({ name }) => name === picked)).toMatchObject({ found: 3, of: 3 });
  expect(adapters.filter(({ name, found }) => name !== picked && found > 0)).toEqual([]);
  // The dev passwords are in the scripts and the local binding, never in the code of the server.
  expect(bundle.includes("dev-only")).toBe(false);
});
