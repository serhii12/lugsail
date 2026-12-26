import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { stage, swapSteps } from "../../../../scripts/init/apply.ts";
import { filesOnDisk } from "../../../../scripts/init/folder.ts";
import { planFor } from "../../../../scripts/init/plan.ts";
import { copyTemplate, removeCopies, runInit } from "./init-copy.ts";

afterAll(removeCopies);

const D1: ReadonlyArray<string> = ["acme", "--db", "d1", "--yes"];

const git = (folder: string, ...args: ReadonlyArray<string>) => {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
  const { status } = spawnSync("git", [...identity, ...args], { cwd: folder });

  expect(status).toBe(0);
};

const commitAll = (folder: string) => {
  git(folder, "init", "--quiet");
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--no-gpg-sign", "--message", "Start");
};

const refusalOf = (folder: string, args = D1): string => {
  const before = filesOnDisk(folder);
  const { status, output } = runInit(folder, args);

  expect({ status, output }).toMatchObject({ status: 1 });
  expect(filesOnDisk(folder)).toEqual(before);
  expect(readdirSync(dirname(folder))).toEqual(["project"]);

  return output;
};

describe("a refused run changes nothing", () => {
  const folder = copyTemplate();

  it.each<[string, ReadonlyArray<string>, string]>([
    ["no name", ["--db", "d1", "--yes"], "Missing <name>"],
    ["no database", ["acme", "--yes"], "Missing --db"],
    ["no yes", ["acme", "--db", "d1"], "--yes"],
    ["an unknown database", ["acme", "--db", "mysql", "--yes"], "postgres, d1"],
    ["an unknown host", ["acme", "--db", "postgres", "--host", "x", "--yes"], "planetscale"],
    ["a host for D1", ["acme", "--db", "d1", "--host", "neon", "--yes"], "--host"],
    ["an unknown flag", ["acme", "--db", "d1", "--force"], "--force"],
    ["two names", ["acme", "notes", "--db", "d1", "--yes"], "one name"],
    ["a capital letter", ["Acme"], "small letters"],
    ["a digit first", ["1acme"], "small letters"],
    ["a path", ["../acme"], "small letters"],
    ["two dashes", ["acme--notes"], "small letters"],
    ["null", ["null"], "reserved"],
    ["true", ["true"], "reserved"],
    ["false", ["false"], "reserved"],
    ["a JavaScript word", ["class"], "reserved"],
    ["41 characters", ["a".repeat(41)], "limit is 40"],
    ["a name that Postgres reserves", ["pg-notes"], "pg_"],
    ["the name of the template", ["lugsail"], "the template"],
  ])("for %s", (_case, args, message) => {
    expect(refusalOf(folder, args)).toContain(message);
  });

  it("and neither does a dry run", () => {
    const before = filesOnDisk(folder);

    expect(runInit(folder, ["acme", "--db", "d1", "--dry-run"])).toMatchObject({ status: 0 });
    expect(filesOnDisk(folder)).toEqual(before);
  });
});

describe("a run in the wrong folder is refused", () => {
  it("below the root, and in a project that is set up", () => {
    const folder = copyTemplate();
    const inner = runInit(join(folder, "apps/app"), D1, "../../scripts/init.ts");

    expect(inner).toMatchObject({ status: 1 });
    expect(inner.output).toContain("not the root folder");
    writeFileSync(join(folder, "package.json"), '{\n  "name": "notes"\n}\n');
    expect(refusalOf(folder)).toContain("already named notes");
  });

  it("when the script there is a link to another copy, and neither copy changes", () => {
    const [origin, folder] = [copyTemplate(), copyTemplate()];
    const before = filesOnDisk(origin);

    rmSync(join(folder, "scripts/init.ts"));
    symlinkSync(join(origin, "scripts/init.ts"), join(folder, "scripts/init.ts"));

    expect(refusalOf(folder)).toContain("not the root folder");
    expect(filesOnDisk(origin)).toEqual(before);
  });
});

describe("with Git", () => {
  it("a run needs a clean project, and reads only tracked files", () => {
    const folder = copyTemplate();

    commitAll(folder);
    writeFileSync(join(folder, "draft.txt"), "for lugsail");
    expect(refusalOf(folder)).toContain("draft.txt");

    writeFileSync(join(folder, ".git/info/exclude"), "draft.txt\n");
    expect(runInit(folder, D1)).toMatchObject({ status: 0 });
    expect(readFileSync(join(folder, "draft.txt"), "utf8")).toBe("for lugsail");
  });

  it("a project in a subfolder of a repo needs to be clean too", () => {
    const folder = copyTemplate();
    const outer = dirname(folder);

    commitAll(outer);
    writeFileSync(join(folder, "AGENTS.md"), "mine\n");

    const { status, output } = runInit(folder, D1);

    expect(status).toBe(1);
    expect(output).toContain("AGENTS.md");
    expect(readFileSync(join(folder, "AGENTS.md"), "utf8")).toBe("mine\n");
    expect(readFileSync(join(folder, "package.json"), "utf8")).toContain('"lugsail"');
  });

  it("a new repo with no commit is fine", () => {
    const folder = copyTemplate();

    git(folder, "init", "--quiet");
    expect(runInit(folder, D1)).toMatchObject({ status: 0 });
  });
});

it("never touches private, ignored or linked files", () => {
  const folder = copyTemplate();
  const outside = join(dirname(folder), "outside.md");

  const own = [
    ".env",
    ".env.example",
    ".dev.vars.local",
    "apps/app/server.key",
    "apps/app/.cloudflare/state.json",
    "node_modules/x/index.js",
    ".scratch/notes.md",
  ].map((path) => join(folder, path));

  for (const path of [...own, outside]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "lugsail");
  }

  symlinkSync(outside, join(folder, "docs/linked.md"));

  expect(runInit(folder, D1)).toMatchObject({ status: 0 });
  expect([...own, outside].map((path) => readFileSync(path, "utf8"))).toEqual(
    [...own, outside].map(() => "lugsail"),
  );
});

// The superuser can write everything.
it.skipIf(process.getuid?.() === 0)("stops before the first change when a file is locked", () => {
  const folder = copyTemplate();

  chmodSync(join(folder, "apps/app/index.html"), 0o444);
  expect(refusalOf(folder)).toContain("apps/app/index.html");
  chmodSync(join(folder, "apps/app/index.html"), 0o644);
  expect(runInit(folder, D1)).toMatchObject({ status: 0 });
});

const stopAfter = (part: number) => {
  const folder = copyTemplate();
  const answers = { name: "acme", database: "d1", host: "later" } as const;

  stage(folder, answers, planFor(filesOnDisk(folder), answers));

  const steps = swapSteps(folder);
  const done = part < 0 ? steps.length + part : Math.floor(steps.length * part);

  steps.slice(0, done).forEach((step) => step());

  return folder;
};

describe("a run that stopped in the middle", () => {
  const complete = copyTemplate();

  runInit(complete, D1);

  it.each([0, 0.1, 0.4, 0.7, -3, -2])("is finished by the same answers, from %s", (part) => {
    const folder = stopAfter(part);
    const isMarked = !readFileSync(join(folder, "package.json"), "utf8").includes('"lugsail"');

    // The new name in the root package.json comes after every other change.
    expect(isMarked).toBe(part === -2);
    expect(runInit(folder, ["other", "--db", "d1", "--yes"]).output).toContain(
      "init.ts acme --db d1 --yes",
    );
    expect(runInit(folder, D1)).toMatchObject({ status: 0 });
    expect(filesOnDisk(folder)).toEqual(filesOnDisk(complete));
    expect(readdirSync(dirname(folder))).toEqual(["project"]);
  });

  it("is a whole project once the script is gone", () => {
    expect(filesOnDisk(stopAfter(-1))).toEqual(filesOnDisk(complete));
  });

  it("starts again when it stopped before the first change", () => {
    const folder = stopAfter(0);
    const staging = join(dirname(folder), ".project.init");

    renameSync(join(staging, "journal.json"), join(staging, "journal.json.new"));

    expect(runInit(folder, D1)).toMatchObject({ status: 0 });
    expect(existsSync(staging)).toBe(false);
    expect(filesOnDisk(folder)).toEqual(filesOnDisk(complete));
  });
});
