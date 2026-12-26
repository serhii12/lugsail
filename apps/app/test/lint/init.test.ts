import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vite-plus/test";

import type { Database } from "../../../../scripts/init/answers.ts";
import { names, otherThan } from "../../../../scripts/init/databases.ts";
import { type Files, readFiles } from "../../../../scripts/init/files.ts";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const folders: string[] = [];

const copyTemplate = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "init-"));

  folders.push(folder);

  for (const path of readFiles(REPO).keys()) {
    cpSync(join(REPO, path), join(folder, path));
  }

  return folder;
};

afterAll(() => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

// The input is a pipe, as for an agent or in CI. A script that waits for it runs into the limit.
const init = (folder: string, ...args: ReadonlyArray<string>) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(folder, "scripts/init.ts"), ...args],
    { encoding: "utf8", timeout: 10_000 },
  );

  return { status, output: stdout + stderr };
};

const git = (folder: string, ...args: ReadonlyArray<string>) => {
  const { status } = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
    { cwd: folder },
  );

  expect(status).toBe(0);
};

// The install writes the lockfile again, and a license keeps the names of its authors.
const isSkipped = (path: string): boolean =>
  path === "pnpm-lock.yaml" || /(?:LICENSE|NOTICE)[^/]*$/u.test(path);

const linesWhere = (
  files: Files,
  isLeft: (line: string, path: string) => boolean,
): ReadonlyArray<string> =>
  [...files].flatMap(([path, text]) =>
    isSkipped(path)
      ? []
      : text
          .split("\n")
          .flatMap((line, index) =>
            isLeft(line, path) ? [`${path}:${index + 1}: ${line.trim()}`] : [],
          ),
  );

// Lint rule tests hold sample code in strings, and it may name any path.
const holdsSampleCode = (text = ""): boolean => /RuleTester|\/rule-tester\.ts"/u.test(text);

const isCodeComment = (path: string, line: string): boolean =>
  /\.tsx?$/u.test(path) && /^\s*(?:\/\/|\/?\*)/u.test(line);

const PATH_IN_DOCS =
  /`((?:apps|database|docs|e2e|migrations|packages|scripts|src|test|tools)\/[^`\s]*|[^`\s]+\/|[^`\s]{2,}\.(?:css|html|json|md|sql|toml|tsx?|ya?ml))`/gu;

const LINK_IN_DOCS = /\]\((?!https?:|#|mailto:)([^)#\s]+)/gu;

// Docs often leave out the start of a path, so any place in the project counts.
const exists = (paths: ReadonlyArray<string>, named: string): boolean => {
  const wanted = named.replace(/^(?:\.\.?\/)+/u, "").replace(/\/$/u, "");

  return paths.some((path) => `/${path}/`.includes(`/${wanted}/`));
};

const deadPaths = (files: Files): ReadonlyArray<string> => {
  const paths = [...files.keys()];

  return [...files].flatMap(([path, text]) =>
    // Vendored docs name files of the project that they come from.
    path.endsWith(".md") && !path.includes("/vendor/")
      ? [...text.matchAll(PATH_IN_DOCS), ...text.matchAll(LINK_IN_DOCS)].flatMap(([, named = ""]) =>
          /[<>*:@]|^\//u.test(named) || exists(paths, named) ? [] : [`${path}: ${named}`],
        )
      : [],
  );
};

describe.each<Database>(["postgres", "d1"])("a new project with %s", (database) => {
  const folder = copyTemplate();
  const { status, output } = init(folder, "acme-notes", "--db", database, "--yes");
  const files = readFiles(folder);

  it("is written, and the next steps fit on six lines", () => {
    expect({ status, output }).toMatchObject({ status: 0 });
    expect(output.split("Next:\n")[1]?.trimEnd().split("\n").length).toBeLessThanOrEqual(6);
  });

  it("has its own name everywhere", () => {
    expect([...files.keys()].filter((path) => /lugsail/iu.test(path))).toEqual([]);
    expect(linesWhere(files, (line) => /lugsail/iu.test(line))).toEqual([]);
    expect(files.get("package.json")).toContain('"name": "acme-notes"');
    expect(files.get("apps/app/package.json")).toContain('"name": "@acme-notes/app"');
    expect(files.get("apps/app/index.html")).toContain("<title>Acme Notes</title>");
  });

  it("links to no repository that exists only under the old name", () => {
    expect(linesWhere(files, (line) => /github\.com\/[^/\s]+\/acme-notes/u.test(line))).toEqual([]);
  });

  it("has nothing of the other database", () => {
    const other = otherThan(database);

    expect([...files.keys()].filter((path) => names(path, other))).toEqual([]);
    expect(
      linesWhere(
        files,
        (line, path) =>
          names(line, other) && !isCodeComment(path, line) && !holdsSampleCode(files.get(path)),
      ),
    ).toEqual([]);
  });

  it("has nothing that serves only the template", () => {
    expect([...files.keys()].filter((path) => /(?:^scripts\/|\/)init[./]/u.test(path))).toEqual([]);
    expect([...files.keys()].filter((path) => path.startsWith("scripts/"))).not.toEqual([
      "scripts/tsconfig.json",
    ]);
    expect(linesWhere(files, (line) => /scripts\/init|template:check/u.test(line))).toEqual([]);
    expect(files.get("AGENTS.md")).not.toContain("this template");
    expect(files.get(".github/workflows/ci.yml")).not.toMatch(/\btemplate\b/u);
  });

  it("names no path in its docs that does not exist", () => {
    expect(deadPaths(files)).toEqual([]);
  });

  it("refuses a second run", () => {
    const again = copyTemplate();
    const manifest = files.get("package.json") ?? "";

    writeFileSync(join(again, "package.json"), manifest);

    const before = readFiles(again);
    const second = init(again, "acme-notes", "--db", database, "--yes");

    expect(second.status).toBe(1);
    expect(second.output).toContain("already named acme-notes");
    expect(readFiles(again)).toEqual(before);
  });
});

describe("a run that must not write", () => {
  const folder = copyTemplate();
  const before = readFiles(folder);

  it.each([
    ["a dry run", ["acme", "--db", "d1", "--dry-run"], 0, "Nothing changed"],
    ["no name", ["--db", "d1", "--yes"], 1, "Missing <name>"],
    ["no database", ["acme", "--yes"], 1, "Missing --db"],
    ["no yes", ["acme", "--db", "d1"], 1, "Missing --yes"],
    ["an unknown database", ["acme", "--db", "mysql", "--yes"], 1, "postgres, d1"],
    ["an unknown host", ["acme", "--db", "postgres", "--host", "x", "--yes"], 1, "planetscale"],
    ["a host for D1", ["acme", "--db", "d1", "--host", "neon", "--yes"], 1, "--host"],
    ["an unknown flag", ["acme", "--db", "d1", "--force"], 1, "--force"],
    ["two names", ["acme", "notes", "--db", "d1", "--yes"], 1, "one name"],
    ["capitals in the name", ["Acme", "--db", "d1", "--yes"], 1, "small letters"],
    ["a name with a digit first", ["1acme", "--db", "d1", "--yes"], 1, "start with a letter"],
    ["a name that is a path", ["../acme", "--db", "d1", "--yes"], 1, "small letters"],
    ["a name of 41 characters", ["a".repeat(41), "--db", "d1", "--yes"], 1, "limit is 40"],
    ["a name that Postgres reserves", ["pg-notes", "--db", "d1", "--yes"], 1, "pg_"],
    ["the name of the template", ["lugsail", "--db", "d1", "--yes"], 1, "the template"],
  ])("%s", (_case, args, status, message) => {
    const run = init(folder, ...args);

    expect(run.status).toBe(status);
    expect(run.output).toContain(message);
    expect(readFiles(folder)).toEqual(before);
  });
});

it("never changes a license or a notice", () => {
  const folder = copyTemplate();
  const licenses = ["LICENSE", "NOTICE", "tools/LICENSE.md"];

  for (const path of licenses) {
    writeFileSync(join(folder, path), "Copyright the lugsail authors. Has code for D1.\n\nD1.\n");
  }

  const before = readFiles(folder);

  expect(init(folder, "acme", "--db", "postgres", "--yes").status).toBe(0);

  const after = readFiles(folder);

  expect(licenses.map((path) => after.get(path))).toEqual(licenses.map((path) => before.get(path)));
});

describe("a folder with Git", () => {
  it("is refused with unsaved changes, and accepted when they are committed", () => {
    const folder = copyTemplate();

    git(folder, "init", "--quiet");
    git(folder, "add", "--all");
    git(folder, "commit", "--quiet", "--no-gpg-sign", "--message", "Start");
    writeFileSync(join(folder, "draft.txt"), "mine");

    const before = readFiles(folder);
    const dirty = init(folder, "acme", "--db", "d1", "--yes");

    expect(dirty.status).toBe(1);
    expect(dirty.output).toContain("draft.txt");
    expect(readFiles(folder)).toEqual(before);

    git(folder, "add", "--all");
    git(folder, "commit", "--quiet", "--no-gpg-sign", "--message", "Draft");

    expect(init(folder, "acme", "--db", "d1", "--yes").status).toBe(0);
  });

  it("is accepted before its first commit", () => {
    const folder = copyTemplate();

    git(folder, "init", "--quiet");

    expect(init(folder, "acme", "--db", "d1", "--yes").status).toBe(0);
  });
});
