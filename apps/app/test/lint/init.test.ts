import { spawnSync } from "node:child_process";
import { readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import type { Database, Host } from "../../../../scripts/init/answers.ts";
import { belongsTo } from "../../../../scripts/init/project.ts";
import {
  cloneTemplate,
  commit,
  git,
  newFolder,
  REPO,
  runInit,
  templateFiles,
  textsIn,
} from "./init-copy.ts";

type Texts = ReadonlyMap<string, string>;

const PROJECTS: ReadonlyArray<readonly [Host, Database]> = [
  ["cloudflare", "postgres"],
  ["cloudflare", "d1"],
  ["own-server", "postgres"],
];

// Written on its own, so it does not share the blind spots of the script.
const WORDS: Record<Database | Host, RegExp> = {
  d1: /\bd1\b|\bd1_|d1database|sqlite/iu,
  postgres:
    /postgres|\bpg\b|\bpg_|sql-pg|psql|pgbouncer|hyperdrive|pooler|docker compose|compose\.yaml|database_owner|planetscale|supabase|\bneon\b|bypassrls|row[ -]level|intenant|onestep/iu,
  // Not the bare word: the bot check is Cloudflare's, and it can stand in front of any server.
  cloudflare:
    /cloudflare:|@cloudflare\/|cloudflare\.config|(?<!\w)\.cloudflare\b|hosting\/cloudflare|cloudflareTracing|hyperdrive|miniflare|workerd|wrangler|\bcf (?:d1|deploy|exec|workers)\b|\bWorkers?\b/u,
  "own-server": /own[- ]server|slipway|kamal|node-server|dockerfile/iu,
};

const ALLOWED: ReadonlyArray<readonly [path: RegExp, line: RegExp, reason: string]> = [
  [
    /\/(?:migration-rules(?:\.test)?|sql-statements)\.ts$/u,
    /row(?:\\s\+| )level|SQLite trigger/iu,
    "One reader for the SQL of both databases.",
  ],
  [
    /(?:\/oxlint\/layers\/index|\/layers\.test|^vite\.config)\.ts$/u,
    /cloudflare|@hono\/node-server/iu,
    "The rule that keeps every host out of src/ names them all.",
  ],
  [
    /\/(?:doctor\.config\.ts|tsconfig\.json)$/u,
    /\.cloudflare\//u,
    "A folder to skip or to read, if it is there.",
  ],
  [/\/hosting\/host\.ts$/u, /own server/iu, "The interface says how the hosts differ."],
];

const isLicense = (path: string): boolean => /(?:LICENSE|NOTICE)[^/]*$/u.test(path);

const linesWith = (files: Texts, words: RegExp): ReadonlyArray<string> =>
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

const deadPaths = (files: Texts): ReadonlyArray<string> => {
  const paths = [...files.keys()];
  const has = (named: string) => paths.some((path) => `${path}/`.startsWith(`${named}/`));

  // In backticks, docs often leave out the start of a path.
  const hasPart = (named: string) => paths.some((path) => `/${path}/`.includes(`/${named}/`));

  return [...files].flatMap(([doc, text]) => {
    // Vendored docs name files of the project that they come from, and a post links to addresses.
    if (!doc.endsWith(".md") || /\/(?:vendor|content)\//u.test(doc)) {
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

const docs = (link: string): Texts =>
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

const clone = cloneTemplate();
const license = "Copyright the lugsail authors. Has code for D1 and Postgres.\n";
const image = Buffer.from([0x89, 0x50, 0xff, 0x00, 0x0a]);

writeFileSync(join(clone, "NOTICE"), license);

writeFileSync(join(clone, "docs/logo.png"), image);

writeFileSync(join(clone, "docs/run.sh"), "#!/bin/sh\n", { mode: 0o755 });

commit(clone);

// Nobody added this file, so no project gets it.
writeFileSync(join(clone, "draft.txt"), "mine");

describe.each(PROJECTS)("a new project on %s with %s", (on, database) => {
  const folder = join(newFolder(), "acme-notes");

  const { status, output } = runInit(clone, [
    "acme-notes",
    "--on",
    on,
    "--db",
    database,
    "--to",
    folder,
    "--yes",
  ]);

  const files = new Map([...textsIn(folder)].filter(([path]) => !isLicense(path)));

  const others = [
    database === "d1" ? "postgres" : "d1",
    on === "cloudflare" ? "own-server" : "cloudflare",
  ] as const;

  it("is written, is a repo with no commit, and the next steps fit on six lines", () => {
    expect({ status, output }).toMatchObject({ status: 0 });
    expect(output.split("Next:\n")[1]?.trimEnd().split("\n").length).toBeLessThanOrEqual(6);
    expect(output).toContain("no commit yet");
    expect(git(folder, "rev-parse", "--show-toplevel")).toBe(`${folder}\n`);
    expect(git(folder, "rev-list", "--all")).toBe("");
  });

  it("keeps every byte and mode of a file that has no text to edit", () => {
    expect(readFileSync(join(folder, "docs/logo.png"))).toEqual(image);
    expect(statSync(join(folder, "docs/run.sh")).mode % 0o1000).toBe(0o755);
    expect(files.has("draft.txt")).toBe(false);
  });

  it("has its own name everywhere", () => {
    expect([...files.keys()].filter((path) => /lugsail/iu.test(path))).toEqual([]);
    expect(linesWith(files, /lugsail|github\.com\/[^/\s]+\/acme-notes/iu)).toEqual([]);
    expect(files.get("apps/app/package.json")).toContain('"name": "@acme-notes/app"');
    expect(files.get("apps/app/app-shell.html")).toContain("<title>Acme Notes</title>");
    expect(files.get("apps/app/src/server/app/browser.ts")).toContain('"acme_notes_session"');
    expect(readFileSync(join(folder, "NOTICE"), "utf8")).toBe(license);
  });

  it.each(others)("has no word of %s, in comments and the lockfile too", (other) => {
    expect([...files.keys()].filter((path) => WORDS[other].test(path))).toEqual([]);
    expect(linesWith(files, WORDS[other])).toEqual([]);
  });

  it("has the files of its host at the root, and starts no workflow that is not ready", () => {
    const own = ["Dockerfile", ".dockerignore", "config/deploy.yml", ".kamal/hooks/pre-deploy"];
    const workflows = [...files.keys()].filter((path) => path.startsWith(".github/workflows/"));

    expect(own.filter((path) => files.has(path))).toEqual(on === "own-server" ? own : []);
    expect(workflows.filter((path) => /<[a-z-]+>/u.test(files.get(path) ?? ""))).toEqual([]);
    expect(files.has("cloudflare.config.ts")).toBe(false);
    expect(files.has("apps/app/cloudflare.config.ts")).toBe(on === "cloudflare");
    expect(files.get("apps/app/package.json")).toContain(`./hosting/${on}/*.ts`);
  });

  it("starts every command of the root in the app", () => {
    const { scripts } = JSON.parse(files.get("package.json") ?? "");
    const app = JSON.parse(files.get("apps/app/package.json") ?? "");

    const leads = Object.values<string>(scripts).flatMap(
      (command) => /^vp run (?:@acme-notes\/app#|-r )(\S+)$/u.exec(command)?.[1] ?? [],
    );

    expect(scripts.dev).toBe("vp run @acme-notes/app#dev");
    expect(leads.filter((name) => app.scripts[name] === undefined)).toEqual([]);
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
    PROJECTS.flatMap(([on, database]) =>
      ["a", "abcdefghij-abcdefghij-abcdefghij-abcdefg"].map(
        (name) => [on, database, name] as const,
      ),
    ),
  )("is right on %s with %s and the name %s", (on, database, name) => {
    const folder = join(newFolder(), name);

    expect(
      runInit(clone, [name, "--on", on, "--db", database, "--to", folder, "--yes"]).status,
    ).toBe(0);
    expect(isFormatted(folder)).toMatchObject({ status: 0 });
  });
});

// D1 is a part of Cloudflare, so what it needs goes with either.
const isOnly = (part: Database | Host) => (path: string) =>
  belongsTo(path, part) || (part === "cloudflare" && belongsTo(path, "d1"));

describe("the packages in adapter.json and host.json", () => {
  const code = templateFiles()
    .filter((path) => /\.tsx?$/u.test(path) && !/^scripts\/init|\/lint\/init/u.test(path))
    .map((path) => [path, readFileSync(join(REPO, path), "utf8")] as const);

  const importedBy = (isMine: (path: string) => boolean): Set<string> => {
    const text = code.flatMap(([path, source]) => (isMine(path) ? [source] : [])).join("\n");

    const found = text.matchAll(
      /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`]((?:@[\w.-]+\/)?\w[\w.-]*)/gu,
    );

    return new Set([...found].flatMap(([, name = ""]) => (name.startsWith("node:") ? [] : [name])));
  };

  it.each([
    ["postgres", "database/postgres/adapter.json"],
    ["d1", "database/d1/adapter.json"],
    ["cloudflare", "hosting/cloudflare/host.json"],
    ["own-server", "hosting/own-server/host.json"],
  ] as const)("are the ones that only %s imports", (part, list) => {
    const isMine = isOnly(part);
    const elsewhere = importedBy((path) => !isMine(path));
    const own = importedBy(isMine).difference(elsewhere);

    expect([...own].toSorted()).toEqual(
      JSON.parse(readFileSync(join(REPO, "apps/app", list), "utf8")).packages,
    );
  });
});
