import { spawnSync } from "node:child_process";
import { globSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";

import { cloneTemplate, newFolder, REPO, runInit } from "./init-copy.ts";

interface Step {
  readonly name?: string;
  readonly run?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly "working-directory"?: string;
}

const VP = join(REPO, "node_modules/vite-plus/bin/vp");
const PATH = process.env["PATH"] ?? "";

const clone = cloneTemplate();

const newProject = (flags: ReadonlyArray<string>): string => {
  const folder = join(newFolder(), "acme");

  expect(runInit(clone, ["acme", ...flags, "--to", folder, "--yes"])).toMatchObject({ status: 0 });

  for (const modules of ["node_modules", "apps/app/node_modules"]) {
    symlinkSync(join(REPO, modules), join(folder, modules));
  }

  return folder;
};

const stepsOf = (folder: string): ReadonlyArray<Step> =>
  globSync(".github/workflows/*.yml", { cwd: folder }).flatMap((path) => {
    const { jobs } = parse(readFileSync(join(folder, path), "utf8"));

    return Object.values<{ steps?: ReadonlyArray<Step> }>(jobs).flatMap(({ steps = [] }) => steps);
  });

// A dry run finds each task and starts none.
const unknownTasks = (folder: string): ReadonlyArray<string> => {
  const calls = stepsOf(folder).flatMap(({ run = "", "working-directory": cwd = "." }) =>
    [...run.matchAll(/\bvp run ((?:-r )?[\w:#@/-]+)/gu)].map(([, task = ""]) => ({ task, cwd })),
  );

  expect(calls).not.toEqual([]);

  return calls.flatMap(({ task, cwd }) => {
    const args = [VP, "run", "--dry-run", ...task.split(" ")];
    const { status } = spawnSync(process.execPath, args, { cwd: join(folder, cwd) });

    return status === 0 ? [] : [`${cwd}: vp run ${task}`];
  });
};

// This step names its tasks in JavaScript, so it runs here, with each task as a dry run.
const runStaticChecks = (folder: string) => {
  const step = stepsOf(folder).find(({ name }) => name?.startsWith("Static checks"));
  const bin = newFolder();

  // Only `pnpm exec vp run` becomes a dry run. vp starts pnpm too, so it gets the real PATH back.
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh
PATH='${PATH}'
[ "$1 $2 $3" = "exec vp run" ] || exec pnpm "$@"
shift 3
case "$*" in *--dry-run*) ;; *) set -- --dry-run "$@" ;; esac
exec "${process.execPath}" "${VP}" run "$@"
`,
    { mode: 0o755 },
  );

  const { status, stdout, stderr } = spawnSync("bash", ["-e", "-c", step?.run ?? "exit 1"], {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, ...step?.env, PATH: `${bin}${delimiter}${PATH}` },
    timeout: 20_000,
  });

  return { status, output: stdout + stderr };
};

describe.each([
  ["cloudflare with postgres", ["--db", "postgres"]],
  ["cloudflare with d1", ["--db", "d1"]],
  ["own-server", ["--on", "own-server"]],
])("the workflows of a new project on %s", (_project, flags) => {
  const folder = newProject(flags);

  it("name only tasks that it has", () => {
    expect(unknownTasks(folder)).toEqual([]);
  });

  it("pass their static checks when every task passes", () => {
    expect(runStaticChecks(folder)).toMatchObject({ status: 0 });
  }, 30_000);
});
