import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import { describe, expect, it, vi } from "vite-plus/test";

import { cloneTemplate, commit, git, newFolder, runInit, snapshot, textsIn } from "./init-copy.ts";

const D1: ReadonlyArray<string> = ["acme", "--db", "d1", "--yes"];

const clone = cloneTemplate();
const beside = dirname(clone);
const untouched = snapshot(clone);

const refusalOf = (args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}): string => {
  const { status, output } = runInit(clone, args, env);

  expect({ status, output }).toMatchObject({ status: 1 });
  expect(readdirSync(beside)).toEqual([basename(clone)]);

  return output;
};

it.each<[string, ReadonlyArray<string>, string]>([
  ["no name", ["--db", "d1", "--yes"], "App name"],
  ["no database", ["acme", "--yes"], "--db"],
  ["no yes", ["acme", "--db", "d1"], "--yes"],
  ["an unknown database", ["acme", "--db", "mysql", "--yes"], "postgres, d1"],
  ["an unknown host", ["acme", "--db", "postgres", "--host", "x", "--yes"], "planetscale"],
  ["a host for D1", ["acme", "--db", "d1", "--host", "neon", "--yes"], "--host"],
  ["an unknown place to run", ["acme", "--on", "heroku", "--yes"], "cloudflare, own-server"],
  [
    "D1 on your own server",
    ["acme", "--on", "own-server", "--db", "d1", "--yes"],
    "--db d1 goes with --on cloudflare only",
  ],
  [
    "a Postgres host for your own server",
    ["acme", "--on", "own-server", "--host", "neon", "--yes"],
    "--host goes with --on cloudflare only",
  ],
  ["an unknown flag", ["acme", "--db", "d1", "--force"], "--force"],
  ["two names", ["acme", "notes", "--db", "d1", "--yes"], "one name"],
  ["a capital letter", ["Acme"], "small letters"],
  ["a digit first", ["1acme"], "small letters"],
  ["a path", ["../acme"], "small letters"],
  ["two dashes", ["acme--notes"], "small letters"],
  ["null", ["null"], "reserved"],
  ["true", ["true"], "reserved"],
  ["a JavaScript word", ["class"], "reserved"],
  ["41 characters", ["a".repeat(41)], "limit is 40"],
  ["a name that Postgres reserves", ["pg-notes"], "pg_"],
  ["the name of the template", ["lugsail"], "the template"],
  ["a target in the template", [...D1, "--to", "docs/new"], "inside the template"],
  ["the template as the target", [...D1, "--to", "."], "inside the template"],
  ["a target with no parent", [...D1, "--to", "../none/acme"], "no such file or directory"],
])("refuses %s and writes nothing", (_case, args, message) => {
  expect(refusalOf(args)).toContain(message);
});

it("writes nothing in a dry run", () => {
  const { status, output } = runInit(clone, ["acme", "--db", "d1", "--dry-run"]);

  expect({ status, output }).toMatchObject({ status: 0 });
  expect(output).toContain("apps/app/package.json");
  expect(readdirSync(beside)).toEqual([basename(clone)]);
});

const startShell = (path = process.env["PATH"] ?? "") =>
  spawnSync(join(clone, "init.sh"), ["acme", "--db", "d1", "--dry-run"], {
    cwd: newFolder(),
    encoding: "utf8",
    env: { ...process.env, PATH: path },
  });

it("starts with init.sh from any folder, and refuses an old Node.js", () => {
  const old = newFolder();

  writeFileSync(join(old, "node"), "#!/bin/sh\necho v24.1.0\n", { mode: 0o755 });

  expect(startShell()).toMatchObject({ status: 0 });
  expect(startShell(`${old}:/usr/bin:/bin`)).toMatchObject({
    status: 1,
    stderr: expect.stringContaining("Node.js 26"),
  });
});

it("writes beside the template, and only once", () => {
  const target = join(beside, "acme");

  expect(runInit(clone, D1)).toMatchObject({ status: 0 });

  const written = snapshot(target);

  expect(runInit(clone, D1)).toMatchObject({ status: 1 });
  expect(snapshot(target)).toEqual(written);
  rmSync(target, { recursive: true });
});

it.each(["cloudflare", "own-server"])("makes a root `dev` that runs a file, on %s", (on) => {
  const target = join(newFolder(), "acme");
  const args = ["acme", "--on", on, "--db", "postgres", "--yes", "--to", target];

  expect(runInit(clone, args)).toMatchObject({ status: 0 });

  const scriptsIn = (folder: string) =>
    JSON.parse(readFileSync(join(target, folder, "package.json"), "utf8")).scripts;

  const [, name = ""] = /^vp run @acme\/app#(\S+)$/u.exec(scriptsIn(".").dev) ?? [];
  const [, file = "none"] = /^node (\S+)/u.exec(scriptsIn("apps/app")[name] ?? "") ?? [];

  expect(existsSync(join(target, "apps/app", file))).toBe(true);
});

it.each([
  ["hourly", ["--db", "postgres", "--host", "neon"]],
  ["every-minute", ["--db", "postgres", "--host", "planetscale"]],
  ["every-minute", ["--db", "postgres"]],
  ["every-minute", ["--db", "d1"]],
])("wakes the jobs up %s with %j", (schedule, flags) => {
  const target = join(newFolder(), "acme");

  expect(runInit(clone, ["acme", ...flags, "--yes", "--to", target])).toMatchObject({ status: 0 });
  expect(textsIn(target).get("apps/app/settings.ts")).toContain(`= "${schedule}";`);
});

describe("a target", () => {
  it("that is empty is used, also through a linked parent", () => {
    const folder = newFolder();

    mkdirSync(join(folder, "real/acme"), { recursive: true });
    symlinkSync(join(folder, "real"), join(folder, "link"));

    expect(runInit(clone, [...D1, "--to", join(folder, "link/acme")])).toMatchObject({ status: 0 });
    expect(textsIn(join(folder, "real/acme")).get("package.json")).toContain('"acme"');
  });

  it("that leads into the template through a link is refused", () => {
    const folder = newFolder();

    symlinkSync(join(clone, "docs"), join(folder, "link"));

    expect(refusalOf([...D1, "--to", join(folder, "link/new")])).toContain("inside the template");
  });

  it.each(["a file", "a link", "a folder in use"])("that is %s stays as it is", (kind) => {
    const folder = newFolder();
    const target = join(folder, "acme");

    mkdirSync(join(folder, "other"));

    if (kind === "a file") {
      writeFileSync(target, "mine");
    } else if (kind === "a link") {
      symlinkSync(join(folder, "other"), target);
    } else {
      mkdirSync(target);
      writeFileSync(join(target, "mine.txt"), "mine");
    }

    const before = snapshot(folder);

    expect(refusalOf([...D1, "--to", target])).toContain("not an empty folder");
    expect(snapshot(folder)).toEqual(before);
    expect(readdirSync(join(folder, "other"))).toEqual([]);
  });
});

const gitWithInit = (command: string): NodeJS.ProcessEnv => {
  const folder = newFolder();
  const real = process.env["PATH"] ?? "";
  const script = `#!/bin/sh\n[ "$1" = init ] && { ${command}; }\nPATH='${real}' exec git "$@"\n`;

  writeFileSync(join(folder, "git"), script, { mode: 0o755 });

  return { PATH: `${folder}:${real}` };
};

describe("a run that breaks off", () => {
  it("removes the folder that it made, and nothing beside it", () => {
    const folder = newFolder();

    writeFileSync(join(folder, "mine.txt"), "mine");

    expect(refusalOf([...D1, "--to", join(folder, "acme")], gitWithInit("exit 9"))).toContain(
      "git init",
    );
    expect(readdirSync(folder)).toEqual(["mine.txt"]);
  });

  it("leaves a folder that was there, empty again", () => {
    const folder = newFolder();

    refusalOf([...D1, "--to", folder], gitWithInit("exit 9"));
    expect(readdirSync(folder)).toEqual([]);
  });

  it("keeps what somebody else put there while it ran, and says what went wrong", () => {
    const folder = newFolder();
    const target = join(folder, "acme");
    const others = "echo mine > mine.txt && echo mine > docs/mine.md && mkdir -p .git";

    const { status, output } = runInit(
      clone,
      [...D1, "--to", target],
      gitWithInit(`${others} && exit 9`),
    );

    expect({ status, output }).toEqual({
      status: 1,
      output: expect.stringContaining("git init"),
    });
    expect([...snapshot(target).keys()].toSorted()).toEqual(
      ["docs/mine.md", "mine.txt"].map((path) => join(target, path)),
    );
  });

  it("keeps a file of somebody else that has the name of one of ours", () => {
    const target = join(newFolder(), "acme");
    const writer = join(newFolder(), "writer.mjs");

    writeFileSync(
      writer,
      `import fs from "node:fs";
const { mkdirSync } = fs;
fs.mkdirSync = (path, ...rest) => {
  const made = mkdirSync(path, ...rest);
  if (path === ${JSON.stringify(target)}) {
    fs.mkdirSync = mkdirSync;
    fs.writeFileSync(path + "/package.json", "mine");
  }
  return made;
};
`,
    );

    const { status, output } = runInit(clone, [...D1, "--to", target], {
      NODE_OPTIONS: `--import ${writer}`,
    });

    expect({ status, output }).toEqual({ status: 1, output: expect.stringContaining("EEXIST") });
    expect(readdirSync(target)).toEqual(["package.json"]);
    expect(readFileSync(join(target, "package.json"), "utf8")).toBe("mine");
  });

  it("goes on when a folder gets a file at the last moment, and says what went wrong", () => {
    const target = join(newFolder(), "acme");
    const writer = join(newFolder(), "writer.mjs");

    writeFileSync(
      writer,
      `import fs from "node:fs";
const { rmdirSync } = fs;
fs.rmdirSync = (path, ...rest) => {
  fs.rmdirSync = rmdirSync;
  fs.writeFileSync(path + "/mine.md", "mine");
  return rmdirSync(path, ...rest);
};
`,
    );

    const { status, output } = runInit(clone, [...D1, "--to", target], {
      ...gitWithInit("exit 9"),
      NODE_OPTIONS: `--import ${writer}`,
    });

    expect({ status, output }).toEqual({
      status: 1,
      output: expect.stringContaining("git init"),
    });
    expect(output).not.toContain("ENOTEMPTY");
    expect([...snapshot(target).keys()].map((path) => basename(path))).toEqual(["mine.md"]);
  });

  it("changes nothing in the template when it is killed", async () => {
    const target = join(newFolder(), "acme");

    const child = spawn(process.execPath, ["scripts/init.ts", ...D1, "--to", target], {
      cwd: clone,
      env: { ...process.env, ...gitWithInit("sleep 5; exit 9") },
      stdio: "ignore",
    });

    const ended = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)));

    await vi.waitFor(() => expect(existsSync(join(target, "vite.config.ts"))).toBe(true));
    child.kill("SIGKILL");

    expect(await ended).toBe("SIGKILL");
    expect(snapshot(clone)).toEqual(untouched);
  });
});

describe("a template that is not clean", () => {
  it("is refused with a changed file, and not with a new one", () => {
    const changed = cloneTemplate();
    const target = join(newFolder(), "acme");

    writeFileSync(join(changed, "draft.txt"), "mine");
    writeFileSync(join(changed, "AGENTS.md"), "mine\n");

    const refused = runInit(changed, [...D1, "--to", target]);

    expect(refused.status).toBe(1);
    expect(refused.output).toContain("AGENTS.md");
    expect(refused.output).not.toContain("draft.txt");
    expect(existsSync(target)).toBe(false);

    git(changed, "checkout", "--quiet", "AGENTS.md");
    expect(runInit(changed, [...D1, "--to", target])).toMatchObject({ status: 0 });
    expect(existsSync(join(target, "draft.txt"))).toBe(false);
  });

  it("is refused with a link in it", () => {
    const linked = cloneTemplate();

    symlinkSync("../README.md", join(linked, "docs/linked.md"));
    commit(linked);

    const { status, output } = runInit(linked, D1);

    expect(status).toBe(1);
    expect(output).toContain("docs/linked.md is a link");
    expect(readdirSync(dirname(linked))).toEqual(["template"]);
  });
});

it("does not write the index of Git when a file only has a new date", () => {
  const touched = cloneTemplate();

  utimesSync(join(touched, "AGENTS.md"), 1, 1);

  const before = snapshot(touched);

  expect(runInit(touched, ["acme", "--db", "d1", "--dry-run"])).toMatchObject({ status: 0 });
  expect(snapshot(touched)).toEqual(before);
});

it("reads the repo of the template when a Git hook names another one", () => {
  const target = join(newFolder(), "acme");
  const env = { GIT_DIR: join(newFolder(), "none"), GIT_INDEX_FILE: "none" };

  expect(runInit(clone, [...D1, "--to", relative(clone, target)], env)).toMatchObject({
    status: 0,
  });
  expect(readFileSync(join(target, "package.json"), "utf8")).toContain('"acme"');
});

it("has not changed one byte of the template in all the runs above", () => {
  expect(snapshot(clone)).toEqual(untouched);
});
