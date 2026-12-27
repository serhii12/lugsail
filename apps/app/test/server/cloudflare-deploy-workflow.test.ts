import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import cloudflareConfig from "../../cloudflare.config.ts";
import { secretNames } from "../../hosting/cloudflare/deploy-rules.ts";

const WORKFLOW = readFileSync(
  join(import.meta.dirname, "../../../../.github/workflows/ci.yml"),
  "utf8",
);

const stepText = (name: string): string =>
  WORKFLOW.split(/\n {6}- /u).find((step) => step.startsWith(`name: ${name}\n`)) ?? "";

// The lines of the step's `run: |` block.
const scriptOf = (name: string): string =>
  (/\n {8}run: \|\n((?: {10}.*\n|\n)+)/u.exec(stepText(name))?.[1] ?? "").replaceAll(
    /^ {10}/gmu,
    "",
  );

const declared = secretNames(cloudflareConfig({ mode: "production", isPreview: false }).worker.env);

// Every secret that a setting can turn on.
const names = [
  "AUTH_CLIENT_SECRET",
  "TURNSTILE_SECRET_KEY",
  "RESEND_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
];

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "deploy-step-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

// Runs the real step, as GitHub does, with a `pnpm` that records what it got.
const runDeployStep = (exitCode: number, given: ReadonlyArray<string> = names) => {
  const pnpm = join(folder, "pnpm");

  writeFileSync(
    pnpm,
    `#!/bin/bash
printf '%s\\n' "$@" > "$RECORD/arguments"
file="\${@: -1}"
cp "$file" "$RECORD/uploaded" && ls -l "$file" | cut -c1-10 > "$RECORD/mode"
exit ${exitCode}
`,
  );
  chmodSync(pnpm, 0o755);

  const { status } = spawnSync("bash", ["-e", "-c", scriptOf("Deploy")], {
    encoding: "utf8",
    env: {
      ...process.env,
      // GitHub gives an empty text for a secret that nobody set.
      ...Object.fromEntries(
        names.map((name) => [name, given.includes(name) ? `value "of" $${name}` : ""]),
      ),
      PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}`,
      RECORD: folder,
      RUNNER_TEMP: folder,
      GITHUB_SHA: "abc123",
    },
  });

  const read = (file: string) => readFileSync(join(folder, file), "utf8").trim();

  return {
    status,
    read,
    uploaded: existsSync(join(folder, "uploaded")),
    left: existsSync(join(folder, "secrets.json")),
  };
};

describe("the deploy step", () => {
  it("deploys production, tagged with the commit, and sends only the declared secrets", () => {
    const { status, read } = runDeployStep(0);

    expect(status).toBe(0);
    expect(read("arguments").split("\n")).toEqual([
      "exec",
      "vp",
      "exec",
      "cf",
      "deploy",
      "--mode",
      "production",
      "--prebuilt",
      "--no-provision",
      "--tag",
      "abc123",
      "--message",
      "abc123",
      "--secrets-file",
      join(folder, "secrets.json"),
    ]);
    expect(JSON.parse(read("uploaded"))).toEqual(
      Object.fromEntries(declared.map((name) => [name, `value "of" $${name}`])),
    );
  });

  it("deploys nothing when a secret has no value", () => {
    const { status, uploaded } = runDeployStep(0, []);

    expect({ failed: status !== 0, uploaded }).toEqual({
      failed: declared.length > 0,
      uploaded: declared.length === 0,
    });
  });

  it.each([0, 3])("keeps the secrets file private and removes it, with exit code %i", (code) => {
    const { status, read, left } = runDeployStep(code);

    expect(status).toBe(code);
    expect(read("mode")).toBe("-rw-------");
    expect(left).toBe(false);
  });
});

describe("the deploy job", () => {
  it("gives every secret to the check and to the deploy", () => {
    const steps = [stepText("Check the settings, secrets and database"), stepText("Deploy")];

    expect(names).toEqual(expect.arrayContaining([...declared]));

    for (const step of steps) {
      expect(names.filter((name) => !step.includes(`${name}: \${{ secrets.${name} }}`))).toEqual(
        [],
      );
    }
  });

  it("has the older commits, which the check compares the migrations with", () => {
    const job = WORKFLOW.slice(WORKFLOW.indexOf("\n  deploy:\n"));

    expect(job.slice(0, job.indexOf("run deploy:check"))).toContain("fetch-depth: 0");
  });

  it("checks, builds, migrates, deploys and verifies, in this order", () => {
    const job = WORKFLOW.slice(WORKFLOW.indexOf("\n  deploy:\n"));

    const commands = [
      "run deploy:check",
      "cf build --mode production",
      "run migrate",
      "cf deploy",
      "run deploy:verify",
    ];

    const places = commands.map((command) => job.indexOf(command));

    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
  });
});
