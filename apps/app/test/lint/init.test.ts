import { spawnSync } from "node:child_process";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import type { Database } from "../../../../scripts/init/answers.ts";
import { type Files, filesOnDisk } from "../../../../scripts/init/folder.ts";
import { belongsTo } from "../../../../scripts/init/plan.ts";
import { copyTemplate, removeCopies, REPO, runInit } from "./init-copy.ts";

afterAll(removeCopies);

const DATABASES: ReadonlyArray<Database> = ["postgres", "d1"];

// Written on its own, so it does not share the blind spots of the script.
const WORDS: Record<Database, RegExp> = {
  d1: /\bd1\b|\bd1_|d1database|miniflare|sqlite/iu,
  postgres:
    /postgres|\bpg\b|\bpg_|sql-pg|psql|pgbouncer|hyperdrive|pooler|docker compose|compose\.yaml|database_owner|planetscale|supabase|\bneon\b|bypassrls|row[ -]level|intenant|onestep/iu,
};

const ALLOWED: ReadonlyArray<readonly [path: RegExp, line: RegExp, reason: string]> = [
  [/^pnpm-lock\.yaml$/u, /miniflare/u, "The Cloudflare Vite plugin needs it for every project."],
  [
    /\/(?:migration-rules(?:\.test)?|sql-statements)\.ts$/u,
    /row(?:\\s\+| )level|SQLite trigger/iu,
    "One reader for the SQL of both databases.",
  ],
];

const isLicense = (path: string): boolean => /(?:LICENSE|NOTICE)[^/]*$/u.test(path);

const linesWith = (files: Files, words: RegExp): ReadonlyArray<string> =>
  [...files].flatMap(([path, text]) =>
    text.split("\n").flatMap((line, index) => {
      // A checksum can hold any letters.
      const isFound = words.test(line.replace(/integrity: \S+/u, ""));

      const isAllowed = ALLOWED.some(
        ([allowedPath, allowedLine]) => allowedPath.test(path) && allowedLine.test(line),
      );

      return isFound && !isAllowed ? [`${path}:${index + 1}: ${line.trim()}`] : [];
    }),
  );

const PATH_IN_DOCS =
  /`((?:apps|database|docs|e2e|migrations|packages|scripts|src|test|tools)\/[^`\s]*|[^`\s]+\/|[^`\s]{2,}\.(?:css|html|json|md|sql|toml|tsx?|ya?ml))`/gu;

const LINK_IN_DOCS = /\]\((?![a-z]+:|#)([^)#\s]+)/gu;

const deadPaths = (files: Files): ReadonlyArray<string> => {
  const paths = [...files.keys()];
  const has = (named: string) => paths.some((path) => `${path}/`.startsWith(`${named}/`));

  // In backticks, docs often leave out the start of a path.
  const hasPart = (named: string) => paths.some((path) => `/${path}/`.includes(`/${named}/`));

  return [...files].flatMap(([doc, text]) => {
    // Vendored docs name files of the project that they come from.
    if (!doc.endsWith(".md") || doc.includes("/vendor/")) {
      return [];
    }

    const links = [...text.matchAll(LINK_IN_DOCS)].flatMap(([, link = ""]) =>
      has(posix.join(posix.dirname(doc), link).replace(/\/$/u, "")) ? [] : [link],
    );

    const named = [...text.matchAll(PATH_IN_DOCS)].flatMap(([, path = ""]) =>
      /[<>*:@]|^\//u.test(path) || hasPart(path.replace(/\/$/u, "")) ? [] : [path],
    );

    return [...links, ...named].map((path) => `${doc}: ${path}`);
  });
};

const docs = (link: string): Files =>
  new Map([
    ["README.md", ""],
    ["docs/backups.md", `[Guide](${link})`],
  ]);

it("resolves a link from the file that holds it", () => {
  expect(deadPaths(docs("README.md"))).toEqual(["docs/backups.md: README.md"]);
  expect(deadPaths(docs("../README.md"))).toEqual([]);
});

const isFormatted = (folder: string) => {
  symlinkSync(join(REPO, "node_modules"), join(folder, "node_modules"));

  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(REPO, "node_modules/vite-plus/bin/vp"), "fmt", "--check", "."],
    { cwd: folder, encoding: "utf8" },
  );

  return { status, output: stdout + stderr };
};

describe.each(DATABASES)("a new project with %s", (database) => {
  const folder = copyTemplate();
  const license = "Copyright the lugsail authors. Has code for D1 and Postgres.\n";

  writeFileSync(join(folder, "NOTICE"), license);

  const { status, output } = runInit(folder, ["acme-notes", "--db", database, "--yes"]);
  const files = new Map([...filesOnDisk(folder)].filter(([path]) => !isLicense(path)));
  const other = database === "d1" ? "postgres" : "d1";

  it("is written, and the next steps fit on six lines", () => {
    expect({ status, output }).toMatchObject({ status: 0 });
    expect(output).toContain(`in ${folder}:`);
    expect(output.split("Next:\n")[1]?.trimEnd().split("\n").length).toBeLessThanOrEqual(6);
  });

  it("has its own name everywhere", () => {
    expect([...files.keys()].filter((path) => /lugsail/iu.test(path))).toEqual([]);
    expect(linesWith(files, /lugsail|github\.com\/[^/\s]+\/acme-notes/iu)).toEqual([]);
    expect(files.get("apps/app/package.json")).toContain('"name": "@acme-notes/app"');
    expect(files.get("apps/app/index.html")).toContain("<title>Acme Notes</title>");
    expect(files.get("apps/app/src/server/app/browser.ts")).toContain('"acme_notes_session"');
    expect(readFileSync(join(folder, "NOTICE"), "utf8")).toBe(license);
  });

  it("has no word of the other database, in comments and the lockfile too", () => {
    expect([...files.keys()].filter((path) => WORDS[other].test(path))).toEqual([]);
    expect(linesWith(files, WORDS[other])).toEqual([]);
  });

  it("has nothing that serves only the template", () => {
    expect([...files.keys()].filter((path) => /^scripts\/init|\/init[.-]/u.test(path))).toEqual([]);
    expect(
      linesWith(
        files,
        /scripts\/init|template:check|this template|^\s*(?:<!--|#|\/\/) (?:only: |end\b)/u,
      ),
    ).toEqual([]);
  });

  it("names no path in its docs that does not exist", () => {
    expect(deadPaths(files)).toEqual([]);
  });
});

describe("the format of a new project", () => {
  // The name moves no line break, so nobody has to format before the first check.
  it.each(
    DATABASES.flatMap((database) =>
      ["a", "abcdefghij-abcdefghij-abcdefghij-abcdefg"].map((name) => [database, name] as const),
    ),
  )("is right with %s and the name %s", (database, name) => {
    const folder = copyTemplate();

    expect(runInit(folder, [name, "--db", database, "--yes"]).status).toBe(0);
    expect(isFormatted(folder)).toMatchObject({ status: 0 });
  });
});

describe("the packages in adapter.json", () => {
  const code = [...filesOnDisk(REPO)].filter(
    ([path]) => /\.tsx?$/u.test(path) && !/^scripts\/init|\/lint\/init/u.test(path),
  );

  const importedBy = (isMine: (path: string) => boolean): Set<string> => {
    const text = code.flatMap(([path, source]) => (isMine(path) ? [source] : [])).join("\n");

    const found = text.matchAll(
      /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`]((?:@[\w.-]+\/)?\w[\w.-]*)/gu,
    );

    return new Set([...found].flatMap(([, name = ""]) => (name.startsWith("node:") ? [] : [name])));
  };

  it.each(DATABASES)("are the ones that only %s imports", (database) => {
    const elsewhere = importedBy((path) => !belongsTo(path, database));
    const own = importedBy((path) => belongsTo(path, database)).difference(elsewhere);
    const list = readFileSync(join(REPO, `apps/app/database/${database}/adapter.json`), "utf8");

    expect([...own].toSorted()).toEqual(JSON.parse(list).packages);
  });
});
