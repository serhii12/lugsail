import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";

import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";

const ROOT = join(import.meta.dirname, "../../../..");

const Fields = Schema.Record(Schema.String, Schema.Unknown);

const Step = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  uses: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(Schema.String),
  with: Schema.optionalKey(Fields),
});

const decodeWorkflow = Schema.decodeUnknownSync(
  Schema.Struct({
    on: Schema.Unknown,
    permissions: Schema.optionalKey(Schema.Unknown),
    jobs: Schema.Record(
      Schema.String,
      Schema.Struct({
        permissions: Schema.optionalKey(Schema.Unknown),
        steps: Schema.optionalKey(Schema.Array(Step)),
      }),
    ),
  }),
);

const files = globSync("{.github,own-server/.github}/workflows/*.{yml,yaml}", { cwd: ROOT }).map(
  (path) => {
    const text = readFileSync(join(ROOT, path), "utf8");

    return { name: basename(path), text, workflow: decodeWorkflow(parse(text)) };
  },
);

const fileOf = (name: string) => files.find((file) => file.name === name)!;

const ci = fileOf("ci.yml").workflow;
const { text: auditText, workflow: audit } = fileOf("audit.yml");

const jobs = files.flatMap(({ name, workflow }) =>
  Object.entries(workflow.jobs).map(([job, { steps = [] }]) => ({ job: `${name} ${job}`, steps })),
);

const allSteps = jobs.flatMap(({ steps }) => steps);
const ciSteps = Object.values(ci.jobs).flatMap(({ steps = [] }) => steps);

const FOLDERS = "${{ steps.pnpm.outputs.store }}\n${{ steps.pnpm.outputs.cache }}\n";

describe("the actions", () => {
  it("are pinned to a full commit SHA", () => {
    const used = files.flatMap(({ text }) =>
      [...text.matchAll(/^[\s-]*["']?uses["']?\s*:\s*(\S+)/gmu)].map(([, action = ""]) => action),
    );

    expect(used.length).toBeGreaterThanOrEqual(allSteps.filter(({ uses }) => uses).length);
    expect(used).not.toEqual([]);
    expect(used.filter((action) => !/^[^@]+@[0-9a-f]{40}$/u.test(action))).toEqual([]);
  });
});

describe("the cache of pnpm", () => {
  it("is saved only on a push to main", () => {
    const saves = allSteps.filter(
      ({ uses = "", with: input = {} }) =>
        (uses.startsWith("actions/cache") && !uses.startsWith("actions/cache/restore@")) ||
        "cache" in input,
    );

    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      if: "github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.pnpm-cache.outputs.cache-hit != 'true'",
      with: { path: FOLDERS, key: "${{ steps.pnpm-cache.outputs.cache-primary-key }}" },
    });
    expect(saves[0]?.uses).toMatch(/^actions\/cache\/save@/u);
  });

  it("is restored before each install, and holds nothing else", () => {
    const installing = jobs.filter(({ steps }) =>
      steps.some(({ run = "" }) => /pnpm install|check-copy/u.test(run)),
    );

    expect(installing).not.toEqual([]);

    for (const { job, steps } of installing) {
      const restore = steps.findIndex(({ uses }) => uses?.startsWith("actions/cache/restore@"));
      const install = steps.findIndex(({ run = "" }) => /pnpm install|check-copy/u.test(run));

      expect({ job, isBefore: restore !== -1 && restore < install }).toEqual({
        job,
        isBefore: true,
      });
      expect(steps[restore]?.with).toEqual({
        path: FOLDERS,
        key: "pnpm-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', '.node-version') }}",
      });
    }
  });
});

describe("the weekly audit", () => {
  it("runs each week and by hand, and may only read", () => {
    expect(audit.on).toEqual({ schedule: [{ cron: "0 9 * * 1" }], workflow_dispatch: null });
    expect(audit.permissions).toEqual({ contents: "read" });
    expect(Object.values(audit.jobs).filter((job) => "permissions" in job)).toEqual([]);
    expect(auditText).not.toMatch(/\bsecrets\./u);
  });

  it.each(["Audit dependencies", "Scan for committed secrets"])("does %s as CI does", (name) => {
    const find = (steps: ReadonlyArray<typeof Step.Type>) =>
      steps.find((step) => step.name === name)?.run;

    expect(find(ciSteps)).toBeDefined();
    expect(find(Object.values(audit.jobs).flatMap(({ steps = [] }) => steps))).toBe(find(ciSteps));
  });
});

describe("a slow or broken download", () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "workflows-"));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const start = (script: string, env: Readonly<Record<string, string>>) =>
    spawnSync("bash", ["-e", "-c", script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`, ...env },
    });

  it("only warns when the setup took long", () => {
    const scripts = new Set(
      ciSteps.flatMap(({ name, run }) => (name === "Check setup time" ? [run ?? ""] : [])),
    );

    expect(scripts.size).toBe(1);

    for (const script of scripts) {
      const now = Math.floor(Date.now() / 1000);
      const slow = start(script, { SETUP_START: String(now - 500), SETUP_LIMIT_SECONDS: "90" });
      const fast = start(script, { SETUP_START: String(now), SETUP_LIMIT_SECONDS: "90" });

      expect(slow.status).toBe(0);
      expect(slow.stdout).toMatch(/^::warning::Setup took 50\ds, more than 90s\.$/mu);
      expect(fast.status).toBe(0);
      expect(fast.stdout).not.toContain("::warning::");
    }
  });

  const downloads = [
    ...new Set(
      ciSteps.flatMap(({ run = "" }) =>
        /docker compose|playwright install/u.test(run) ? [run] : [],
      ),
    ),
  ];

  it.each(downloads)("is tried one more time, and no more: %s", (script) => {
    const tries = join(folder, "tries");

    for (const command of ["docker", "pnpm"]) {
      writeFileSync(
        join(folder, command),
        `#!/bin/sh
case "$*" in *pull*|*"playwright install"*) ;; *) exit 0;; esac
echo x >> "${tries}"
[ "$(wc -l < "${tries}")" -gt "$FAILURES" ]
`,
        { mode: 0o755 },
      );
    }

    const countTries = () => readFileSync(tries, "utf8").trim().split("\n").length;

    expect(start(script, { FAILURES: "1" }).status).toBe(0);
    expect(countTries()).toBe(2);

    rmSync(tries);

    expect(start(script, { FAILURES: "9" }).status).not.toBe(0);
    expect(countTries()).toBe(2);
  });
});
