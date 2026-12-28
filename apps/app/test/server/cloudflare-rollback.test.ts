import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import type { Version } from "../../hosting/cloudflare/deploy/cloud.ts";
import { runRollback } from "../../hosting/cloudflare/rollback-run.ts";
import { type Fault, memoryCloud } from "../support/cloudflare-cloud.ts";

const READY = { missing: undefined, problems: [], notes: [], migrateTo: undefined };
const TOKEN = "planted-token-value";
const ENV = { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: "account" };

let folder: string;
let good: string;
let bad: string;

// On a branch that never went out, with one more migration.
let draft: string;

const git = (...args: ReadonlyArray<string>): string =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...args],
    // A hook sets GIT_DIR, and that would point these commands at the real repo.
    { cwd: folder, encoding: "utf8", env: { PATH: process.env["PATH"], HOME: folder } },
  ).trim();

const commitFile = (name: string): string => {
  writeFileSync(join(folder, "migrations", name), "SELECT 1;\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", name);

  return git("rev-parse", "HEAD");
};

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "rollback-"));
  mkdirSync(join(folder, "migrations"));
  git("init", "--quiet", "--initial-branch=main");
  good = commitFile("0001_init.sql");
  bad = commitFile("0002_add_notes.sql");
  git("switch", "--quiet", "--create", "draft");
  draft = commitFile("0003_draft.sql");
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

// The newest first.
const versions = (): ReadonlyArray<Version> => [
  { id: "v3", commit: bad, live: true },
  { id: "v2", commit: undefined, live: false },
  { id: "v1", commit: good, live: false },
];

// This one answers visitors, and that one is older.
const liveThen = (live: string | undefined, older: string): ReadonlyArray<Version> => [
  { id: "v2", commit: live, live: true },
  { id: "v1", commit: older, live: false },
];

interface Setup {
  readonly args: ReadonlyArray<string>;
  // Undefined when nobody is there.
  readonly typed?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly start?: ReadonlyArray<Version>;
  readonly fault?: Fault;
  readonly says?: string;
  // What Cloudflare has once the question is on the screen.
  readonly atQuestion?: ReadonlyArray<Version>;
  readonly answers?: boolean;
}

// The command itself, with an account in memory.
const run = async ({
  args,
  typed,
  env = ENV,
  start = versions(),
  fault,
  says = "Refused.",
  atQuestion,
  answers = true,
}: Setup) => {
  const cloud = memoryCloud({ database: READY, versions: start, says });
  const lines: string[] = [];
  const checked: string[] = [];
  const reads = vi.fn<typeof cloud.versions>(cloud.versions);

  cloud.breakAt(fault);

  const { exitCode, stdout } = await runRollback(
    {
      args,
      env,
      ask: async (question) => {
        lines.push(question);
        cloud.setVersions(atQuestion ?? start);

        return typed;
      },
      tell: (line) => {
        lines.push(line);
      },
    },
    {
      worker: "harbor",
      secrets: ["CLOUDFLARE_API_TOKEN"],
      cloud: { versions: reads, putLive: cloud.putLive },
      folder,
      isAnswering: (commit) => {
        checked.push(commit);

        return answers;
      },
    },
  );

  const output = lines.join("\n");

  // Whatever a test does, no value of a secret may show.
  expect(output + stdout).not.toContain(TOKEN);

  return { exitCode, stdout, output, checked, reads, writes: cloud.writes };
};

describe("vp run rollback", () => {
  it("shows the plan, asks, puts the commit back, checks it and says what is left", async () => {
    const { exitCode, stdout, output, writes, checked } = await run({
      args: [good.slice(0, 10)],
      typed: "yes",
    });

    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ commit: good, changed: true });
    // The one that the plan showed.
    expect(writes).toEqual([`checked ${/Live after it.*version (\w+)/u.exec(output)?.[1]}`]);
    expect(writes).toEqual(["checked v1"]);
    expect(checked).toEqual([good]);
    expect(output).toContain(`Rollback of the Worker harbor:
- Live now: commit ${bad} (version v3)
- Live after it, for every visitor: commit ${good} (version v1)
It does not undo migrations, data,`);
    expect(output).toMatch(/does not have these migrations:\n- migrations\/0002_add_notes\.sql\n/u);
    expect(output).not.toContain("0001_init.sql");
    expect(output).toContain("Now revert the bad commit on main.");
  });

  // The checkout is on `draft`, and its own migration is no topic.
  it.each([
    ["names what the live commit has more", () => liveThen(bad, good), ["0002_add_notes.sql"]],
    ["says nothing when the live commit has no more", () => liveThen(good, bad), []],
    [
      "names each once for a split",
      () => [...liveThen(bad, good), { id: "v3", commit: draft, live: true }],
      ["0002_add_notes.sql", "0003_draft.sql"],
    ],
  ])("compares the migrations with what is live: %s", async (_name, start, names) => {
    const { output } = await run({ args: [start()[1]?.commit ?? ""], start: start() });

    expect(output.match(/\d{4}_\w+\.sql/gu) ?? []).toEqual(names);
    expect(output).not.toContain("Git cannot tell");
  });

  it("names a migration that is live though the wanted commit is checked out", async () => {
    git("switch", "--quiet", "--detach", good);

    try {
      expect((await run({ args: ["HEAD"] })).output).toContain("- migrations/0002_add_notes.sql");
    } finally {
      git("switch", "--quiet", "draft");
    }
  });

  it.each([
    ["has no commit", undefined],
    ["has a commit that Git does not know", "f00d"],
  ])("says that Git cannot tell when the live version %s, and goes on", async (_name, live) => {
    const { exitCode, output } = await run({
      args: [good, "--yes"],
      start: liveThen(live, good),
    });

    expect(output).toContain("Git cannot tell which migrations are newer");
    expect(exitCode).toBe(0);
  });

  it("names both versions of a split deployment, and replaces them", async () => {
    const start = versions().map(({ id, commit }) => ({ id, commit, live: id !== "v1" }));
    const { output, writes } = await run({ args: ["--yes", good], start });
    const first = await run({ args: ["--yes", bad], start });

    expect(output).toContain(`for a part of the visitors: commit ${bad}`);
    expect(output).toContain("for a part of the visitors: no commit tag (version v2)");
    expect(writes).toEqual(["checked v1"]);
    // This one has a part of the visitors already.
    expect(first.writes).toEqual(["checked v3"]);
  });

  it.each([
    ["an unknown commit", ["abc123"], 1],
    ["no commit", [], 2],
  ])("lists what it can roll back to for %s", async (_name, args, code) => {
    const { exitCode, output, writes } = await run({ args });

    expect(exitCode).toBe(code);
    expect(output).toContain(`the newest first:\n- ${bad} (live now)\n- ${good}`);
    expect(writes).toEqual([]);
  });

  it("changes nothing when the commit answers every visitor already", async () => {
    const { exitCode, stdout, output, writes } = await run({ args: [bad] });

    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ commit: bad, changed: false });
    expect(output).toBe(`Commit ${bad} already answers every visitor. Nothing changed.`);
    expect(writes).toEqual([]);
  });

  it("never runs in a pipeline, and asks Cloudflare nothing there", async () => {
    const { exitCode, output, reads, writes } = await run({
      args: [good, "--yes"],
      env: { ...ENV, CI: "true" },
    });

    expect(exitCode).toBe(1);
    expect(output).toContain("Only a person runs this");
    expect(reads).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it.each(Object.keys(ENV))("asks Cloudflare nothing without %s", async (name) => {
    const { exitCode, output, reads } = await run({ args: [good], env: { ...ENV, [name]: " " } });

    expect(exitCode).toBe(1);
    expect(output).toBe(`${name} has no value in your shell. Nothing changed.`);
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([
    ["no", { typed: "no" }, 1],
    ["nobody", {}, 2],
  ])("writes nothing when the answer comes from %s", async (_name, answer, code) => {
    const { exitCode, writes } = await run({ args: [good], ...answer });

    expect(exitCode).toBe(code);
    expect(writes).toEqual([]);
  });

  it.each([
    [
      "another commit went live",
      () => [
        { id: "v4", commit: "other", live: true },
        ...versions().map(({ id, commit }) => ({ id, commit, live: false })),
      ],
    ],
    [
      "a newer version of the same commit came",
      () => [{ id: "v4", commit: good, live: false }, ...versions()],
    ],
  ])("writes nothing when %s after the plan, and looks once", async (_name, atQuestion) => {
    const { exitCode, stdout, output, writes, reads, checked } = await run({
      args: [good],
      typed: "yes",
      atQuestion: atQuestion(),
    });

    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(output).toContain("The versions changed since you were asked. Nothing changed.");
    expect(writes).toEqual([]);
    expect(checked).toEqual([]);
    // For the plan, and after the yes. What it compares and what it picks from is one list.
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("takes the old values of secrets only with its flag", async () => {
    const setup = {
      fault: "secrets",
      says: "The following secrets have changed: MAIL_KEY",
    } as const;

    const without = await run({ args: [good, "--yes"], ...setup });
    const withFlag = await run({ args: [good, "--yes", "--old-secrets"], ...setup });

    expect(without.exitCode).toBe(1);
    expect(without.output).toContain("since that version: MAIL_KEY.");
    expect(without.output).toContain(`vp run rollback ${good} --old-secrets`);
    expect(without.writes).toEqual(["checked v1"]);
    expect(without.checked).toEqual([]);
    expect(withFlag.exitCode).toBe(0);
    expect(withFlag.output).toContain("its old value comes back too");
    expect(withFlag.writes).toEqual(["checked v1", "bypassed v1"]);
  });

  it("does not tell a person to do the same again when the bypass is refused too", async () => {
    const says = "The following secrets have changed: MAIL_KEY";

    const { exitCode, output, writes } = await run({
      args: [good, "--yes", "--old-secrets"],
      fault: "secrets-always",
      says,
    });

    expect(exitCode).toBe(1);
    expect(output).toContain(
      `Cloudflare still refused, though you accept the old values of the secrets: ${says}`,
    );
    expect(output).not.toContain("vp run rollback");
    expect(writes).toEqual(["checked v1", "bypassed v1"]);
  });

  it("shows the reason of another refusal, with no secret in it and no bypass", async () => {
    const { exitCode, output, checked, writes } = await run({
      args: [good, "--yes", "--old-secrets"],
      fault: "put",
      says: `The bucket is gone, says ${TOKEN}.`,
    });

    expect(exitCode).toBe(1);
    expect(output).toContain("The bucket is gone, says <CLOUDFLARE_API_TOKEN>.");
    expect(writes).toEqual(["checked v1"]);
    expect(checked).toEqual([]);
  });

  it("changes nothing when Cloudflare gives no list", async () => {
    const { exitCode, output, writes } = await run({
      args: [good, "--yes"],
      fault: "silence",
      says: `No list for ${TOKEN}.`,
    });

    expect(exitCode).toBe(1);
    expect(output).toContain(
      "No list for <CLOUDFLARE_API_TOKEN>. Nothing changed. Check CLOUDFLARE_API_TOKEN",
    );
    expect(writes).toEqual([]);
  });

  it("fails when the check after it fails, and still says what is left", async () => {
    const { exitCode, stdout, output } = await run({ args: [good, "--yes"], answers: false });

    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(output).toContain("nothing proves which release answers visitors");
    expect(output).toContain("Now revert the bad commit on main.");
  });

  it.each([["--force"], ["another"]])("refuses the argument %s", async (extra) => {
    const { exitCode, output, reads } = await run({ args: [good, "--yes", extra] });

    expect(exitCode).toBe(2);
    expect(output).toBe("Use: vp run rollback <commit> [--old-secrets] [--yes]");
    expect(reads).not.toHaveBeenCalled();
  });
});
