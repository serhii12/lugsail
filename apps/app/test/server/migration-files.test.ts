import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { listMigrations } from "../../database/migration-files.ts";
import { activeDatabase } from "../support/adapter.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "migration-files-"));
  mkdirSync(join(root, activeDatabase));
  writeFileSync(join(root, activeDatabase, "0001_init.sql"), "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("lists the files in the order of their numbers", () => {
  writeFileSync(join(root, activeDatabase, "0010_b.sql"), "");
  writeFileSync(join(root, activeDatabase, "0009_z.sql"), "");

  expect(listMigrations(root)).toEqual({
    paths: ["0001_init.sql", "0009_z.sql", "0010_b.sql"].map((name) => `${activeDatabase}/${name}`),
    problems: [],
  });
});

it.each([
  ["a file beside the folders", "0002_late.sql"],
  ["a folder of no database", "old/0002_late.sql"],
  ["a folder in the folder", `${activeDatabase}/old/0002_late.sql`],
  ["a hidden file", `${activeDatabase}/.0002_late.sql`],
  ["one digit", `${activeDatabase}/2_late.sql`],
  ["a dash", `${activeDatabase}/0002-late.sql`],
  ["a capital letter", `${activeDatabase}/0002_Late.sql`],
  ["another extension", `${activeDatabase}/0002_late.txt`],
  ["a number that is taken", `${activeDatabase}/0001_late.sql`],
])("has a problem with %s", (_name, path) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), "");

  expect(listMigrations(root).problems).toHaveLength(1);
});

it("has a problem with a link, to a file and to the folder of a database", () => {
  symlinkSync(
    join(root, activeDatabase, "0001_init.sql"),
    join(root, activeDatabase, "0002_x.sql"),
  );
  expect(listMigrations(root).problems.join()).toContain("0002_x.sql is a link");

  const linked = join(root, "linked");

  mkdirSync(linked);
  symlinkSync(join(root, activeDatabase), join(linked, activeDatabase));
  expect(listMigrations(linked).problems).toHaveLength(1);
});
