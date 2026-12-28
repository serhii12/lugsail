import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import type { Version } from "../../hosting/cloudflare/deploy/cloud.ts";
import { targetOn } from "../../hosting/cloudflare/deploy/release.ts";
import { runRollback } from "../../hosting/cloudflare/rollback-run.ts";
import { type Fault, memoryCloud } from "../support/cloudflare-cloud.ts";
import { createProduct, SECRETS } from "../support/cloudflare-product.ts";

const READY = { missing: undefined, problems: [], notes: [], migrateTo: undefined };
const TOKEN = "planted-token-value";
const ENV = { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: "account" };

let folder: string;
let good: string;
let bad: string;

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

const withOlder = (commit: string): ReadonlyArray<Version> => [
  { id: "v2", commit: undefined, live: true },
  { id: "v1", commit, live: false },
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
  const app = { name: "harbor", problems: () => [], secrets: ["CLOUDFLARE_API_TOKEN"] };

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
      worker: app.name,
      secrets: app.secrets,
      versions: reads,
      targetWith: (acceptsOldSecrets) => targetOn(cloud, { ...app, acceptsOldSecrets }),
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

  it("says nothing of migrations when none is newer, and says when Git cannot tell", async () => {
    const same = await run({ args: [bad], start: withOlder(bad) });
    const unknown = await run({ args: ["f00d"], start: withOlder("f00d"), typed: "yes" });

    expect(same.output).toContain("- Live now: no commit tag (version v2)");
    expect(same.output).not.toMatch(/these migrations|Git cannot tell/u);
    expect(unknown.output).toContain("Git cannot tell which migrations are newer");
    expect(unknown.exitCode).toBe(0);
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
    const { exitCode, output, writes } = await run({ args: [bad] });

    expect(exitCode).toBe(0);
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
    ["is live", { live: true }],
    ["has the same commit", { live: false }],
  ])("writes nothing when a new version that %s came while it asked", async (_name, { live }) => {
    const newer = { id: "v4", commit: good, live };

    const { exitCode, output, writes } = await run({
      args: [good],
      typed: "yes",
      atQuestion: [
        newer,
        ...versions().map(({ id, commit, live: was }) => ({ id, commit, live: was && !live })),
      ],
    });

    expect(exitCode).toBe(1);
    expect(output).toContain("The versions changed since you were asked.");
    expect(writes).toEqual([]);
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

  it("shows the reason of another refusal, with no secret in it", async () => {
    const { exitCode, output, checked } = await run({
      args: [good, "--yes"],
      fault: "put",
      says: `The bucket is gone, says ${TOKEN}.`,
    });

    expect(exitCode).toBe(1);
    expect(output).toContain("The bucket is gone, says <CLOUDFLARE_API_TOKEN>.");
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

// The real program, with a stand-in for `cf` and for the check.
it("runs one deployment with cf, then the check, and builds and migrates nothing", async () => {
  const product = createProduct(ENV);

  try {
    const older = product.git("rev-parse", "HEAD");
    const tag = JSON.stringify({ "workers/tag": older });

    // The build is gone, and a file is in no commit.
    product.write("src/draft.ts", "export {};\n");
    product.live("v1");
    product.setVersions(`[{"id":"v1"},{"id":"v0","annotations":${tag}}]`);

    const write = `workers deployments create --worker ${product.worker} --strategy percentage --versions [{"version_id":"v0","percentage":100}]`;
    const first = await product.run("rollback", { args: [older], typed: "yes" });

    expect(first).toMatchObject({ status: 0 });
    expect(JSON.parse(first.stdout)).toEqual({ commit: older, changed: true });
    expect(product.calls()).toEqual([write, `verify ${older}`]);
    expect(Object.values(SECRETS).filter((secret) => first.output.includes(secret))).toEqual([]);

    product.notReady();

    expect((await product.run("rollback", { args: [older, "--yes"] })).status).toBe(1);
    expect(product.calls()).toEqual([write, `verify ${older}`, write, `verify ${older}`]);
  } finally {
    product.remove();
  }
}, 30_000);
