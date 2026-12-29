import { spawnSync } from "node:child_process";
import { readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";

import type { Database, Host } from "../../../../scripts/init/answers.ts";
import { belongsTo } from "../../../../scripts/init/project.ts";
import { PROGRAMS } from "../../scripts/check-docs.ts";
import { docProblems } from "../../scripts/doc-rules.ts";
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
    /cloudflare:|@cloudflare\/|cloudflare\.config|(?<!\w)\.cloudflare\b|hosting\/cloudflare|cloudflareTracing|[Hh]yperdrive|HYPERDRIVE|Cloudflare Workflows|miniflare|workerd|wrangler|\bcf (?:d1|deploy|exec|workers)\b|\bWorkers?\b/u,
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

  it("has the rollback workflow only on Cloudflare", () => {
    expect(files.has(".github/workflows/rollback.yml")).toBe(on === "cloudflare");
    expect(files.has("deploy-workflows/rollback.yml")).toBe(on === "own-server");
  });

  it("deploys from CI only on Cloudflare, once every other job passed", () => {
    const { jobs } = parse(files.get(".github/workflows/ci.yml") ?? "");
    const checks = Object.keys(jobs).filter((name) => !["checks-passed", "deploy"].includes(name));

    expect(jobs["checks-passed"].needs).toEqual(checks);
    expect(jobs.deploy?.needs).toBe(on === "cloudflare" ? "checks-passed" : undefined);

    const steps: ReadonlyArray<{ env?: object }> = jobs.deploy?.steps ?? [];

    expect(steps.some(({ env = {} }) => "DATABASE_OWNER_URL" in env)).toBe(
      on === "cloudflare" && database === "postgres",
    );
  });

  it("starts every command of the root in the app", () => {
    const { scripts } = JSON.parse(files.get("package.json") ?? "");
    const app = JSON.parse(files.get("apps/app/package.json") ?? "");

    const leads = Object.values<string>(scripts).flatMap(
      (command) => /^vp run (?:@acme-notes\/app#|-r )(\S+)$/u.exec(command)?.[1] ?? [],
    );

    expect(scripts.dev).toBe("vp run @acme-notes/app#dev");
    expect(leads.filter((name) => app.scripts[name] === undefined)).toEqual([]);

    for (const name of ["deploy:github", "deploy:token", "rollback"]) {
      expect(leads.includes(name)).toBe(on === "cloudflare");
      expect(name in app.scripts).toBe(on === "cloudflare");
    }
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

  it("has no page, form, picture or badge that speaks for the template", () => {
    const community =
      /^(?:CODE_OF_CONDUCT|CONTRIBUTING)|^\.github\/(?!workflows\/|rulesets\/|dependabot)/u;

    expect(templateFiles().filter((path) => community.test(path))).not.toEqual([]);
    expect([...files.keys()].filter((path) => community.test(path))).toEqual([]);
    expect(linesWith(files, /banner-(?:light|dark)|badge\.svg|scorecard|img\.shields/iu)).toEqual(
      [],
    );
    expect(files.get("SECURITY.md")).toContain("Report a vulnerability");
  });

  it("has a guide for the owner that fits its host and its database", () => {
    const guide = files.get("docs/operations.md") ?? "";

    const words = {
      cloudflare: ["vp exec cf ", "CLOUDFLARE_API_TOKEN", "DEPLOY_ENABLED", "ci.yml"],
      "own-server": ["platform-db", "Infisical", "acme_notes_backup", "deploy.yml"],
    };

    const found = Object.values(words)
      .flat()
      .filter((word) => guide.includes(word));

    expect(found).toEqual(words[on]);
    expect(guide).not.toContain("Cloudflare");
    expect(guide.split("### Database passwords").length - 1).toBe(database === "d1" ? 0 : 1);
    expect(guide.split("pg_terminate_backend").length - 1).toBe(database === "d1" ? 0 : 1);
    expect(guide.includes("DATABASE_OWNER_URL")).toBe(on === "cloudflare" && database !== "d1");
  });

  it("says only on Cloudflare that a slow step waits for the timer", () => {
    const record = files.get("docs/adr/0004-one-job-runner-on-a-table.md") ?? "";

    expect(record).toContain("no dashboard.");
    expect(record.includes("a slow step waits for the next run of the timer")).toBe(
      on === "cloudflare",
    );
  });

  it("names nothing in its docs that does not exist", () => {
    expect(docProblems(files, PROGRAMS)).toEqual([]);
  });
});

describe("the format of a new project", () => {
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
