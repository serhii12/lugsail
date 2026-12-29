import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { parse } from "yaml";

import cloudflareConfig from "../../cloudflare.config.ts";
import { secretNames } from "../../hosting/cloudflare/deploy-rules.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";

vi.setConfig({ testTimeout: 30_000 });

const Texts = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]));

const Step = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  uses: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(Schema.String),
  "timeout-minutes": Schema.optionalKey(Schema.Unknown),
  "continue-on-error": Schema.optionalKey(Schema.Unknown),
  "working-directory": Schema.optionalKey(Schema.String),
  env: Schema.optionalKey(Texts),
  with: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

const Job = Schema.Struct({
  if: Schema.optionalKey(Schema.String),
  needs: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  env: Schema.optionalKey(Texts),
  permissions: Schema.optionalKey(Texts),
  steps: Schema.Array(Step),
});

const { jobs } = Schema.decodeUnknownSync(
  Schema.Struct({ jobs: Schema.Record(Schema.String, Job) }),
)(parse(readFileSync(join(import.meta.dirname, "../../../../.github/workflows/ci.yml"), "utf8")));

const deploy = jobs["deploy"]!;
const gate = jobs["checks-passed"]!;

const COMMAND = 'pnpm exec vp run deploy --yes "${GITHUB_SHA}"';

const deployStep = deploy.steps.find(({ run }) => run === COMMAND);
const guard = deploy.steps.find(({ name }) => name === "Stop after a rollback");

const declared = secretNames(cloudflareConfig({ mode: "production", isPreview: false }).worker.env);

const names = [
  "AUTH_CLIENT_SECRET",
  "TURNSTILE_SECRET_KEY",
  "RESEND_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
] as const;

describe("the deploy step", () => {
  let api: CloudflareApi;
  let product: Product;

  beforeEach(async () => {
    api = await startCloudflareApi();
    product = createProduct(api.env);
  });

  afterEach(async () => {
    await api.stop();
    product.remove();
  });

  const runDeployStep = (env: Readonly<Record<string, string>> = {}) =>
    product.run("deploy-run", {
      args: (COMMAND.split(" deploy ")[1] ?? "")
        .replace('"${GITHUB_SHA}"', product.git("rev-parse", "HEAD"))
        .split(" "),
      env: { CI: "true", GITHUB_ACTIONS: "true", ...env },
    });

  const recordUpload = (exitCode: number) => {
    product.onCf(
      "deploy",
      `cp "$SECRETS" "${product.app}/uploaded"; ls -l "$SECRETS" | cut -c1-10 > "${product.app}/mode"
echo "$SECRETS" > "${product.app}/path"; exit ${exitCode}`,
    );
  };

  const read = (file: string) => readFileSync(join(product.app, file), "utf8").trim();

  it("checks, builds, migrates, deploys and verifies the commit, in this order, and asks nobody", async () => {
    const commit = product.git("rev-parse", "HEAD");
    const { status, output } = await runDeployStep();

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(output).not.toMatch(/Type yes|do not deploy from here/u);
    expect(product.calls().map((call) => call.replace(/ --secrets-file .*/u, ""))).toEqual([
      "build --mode production",
      "migrate",
      `deploy --mode production --prebuilt --no-provision --tag ${commit} --message ${commit}`,
      `verify ${commit}`,
    ]);
  });

  it("sends only the declared secrets", async () => {
    recordUpload(0);
    await runDeployStep();

    const planted: Readonly<Record<string, string>> = SECRETS;

    expect(JSON.parse(read("uploaded"))).toEqual(
      Object.fromEntries(declared.map((name) => [name, planted[name]])),
    );
  });

  it("changes nothing when a secret has no value", async () => {
    const { status, output } = await runDeployStep({
      CLOUDFLARE_API_TOKEN: "",
      ...Object.fromEntries(names.map((name) => [name, ""])),
    });

    expect(status).toBe(1);
    expect(
      ["CLOUDFLARE_API_TOKEN", ...declared].filter(
        (name) => !output.includes(`${name} has no value.`),
      ),
    ).toEqual([]);
    expect(product.calls()).toEqual([]);
  });

  it("migrates nothing when the build fails", async () => {
    product.onCf("build", "exit 1");

    expect((await runDeployStep()).status).toBe(1);
    expect(product.calls()).toEqual(["build --mode production"]);
  });

  it.each([0, 3])(
    "keeps the secrets file private and removes it, with exit code %i",
    async (code) => {
      recordUpload(code);

      expect((await runDeployStep()).status).toBe(code === 0 ? 0 : 1);
      expect(read("mode")).toBe("-rw-------");
      expect(existsSync(read("path"))).toBe(false);
    },
  );
});

const readWorkflow = (name: string) =>
  parse(
    readFileSync(join(import.meta.dirname, `../../../../.github/workflows/${name}.yml`), "utf8"),
  );

describe("the rollback workflow", () => {
  const workflow = readWorkflow("rollback");
  const job = Schema.decodeUnknownSync(Job)(workflow.jobs.rollback);
  const command = job.steps.find(({ name }) => name === "Roll back");

  it("shares one queue with the deploy job, and neither cancels the other", () => {
    const queue = { group: "deploy-production", "cancel-in-progress": false, queue: "max" };

    expect(readWorkflow("ci").jobs.deploy.concurrency).toEqual(queue);
    expect(workflow.jobs.rollback.concurrency).toEqual(queue);
    expect(workflow.concurrency).toBeUndefined();
  });

  it("starts only by hand, in production, and may only read the repo", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflow.jobs)).toEqual(["rollback"]);
    expect(workflow.jobs.rollback.environment).toBe("production");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.rollback.permissions).toBeUndefined();
  });

  it("runs only from main, with no function that skips the condition", () => {
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
    expect(job.if).not.toMatch(/\b(?:always|failure|cancelled|success)\s*\(/u);
  });

  it("pins every action to a full commit SHA", () => {
    const used = job.steps.flatMap(({ uses }) => uses ?? []);

    expect(used).toHaveLength(3);
    expect(used.filter((uses) => !/^[^@]+@[0-9a-f]{40}$/u.test(uses))).toEqual([]);
  });

  it("puts no expression in a script, and checks out no commit of an input", () => {
    expect(job.steps.filter(({ run }) => run?.includes("${{"))).toEqual([]);
    expect(job.steps[0]?.uses).toMatch(/^actions\/checkout@/u);
    expect(job.steps[0]?.with).toEqual({ "persist-credentials": false, "fetch-depth": 0 });
  });

  it("runs in the app, and gives the token to the rollback alone", () => {
    const others = job.steps.filter((step) => step !== command);

    expect(command?.["working-directory"]).toBe("apps/app");
    expect(command?.env).toEqual({
      COMMIT: "${{ inputs.commit }}",
      OLD_SECRETS: "${{ inputs.old_secrets && '--old-secrets' || '' }}",
      CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
      CLOUDFLARE_ACCOUNT_ID: "${{ vars.CLOUDFLARE_ACCOUNT_ID }}",
    });
    expect(JSON.stringify([workflow.env, job.env, others])).not.toMatch(/\bsecrets\b/iu);
  });

  it.each([
    ["", []],
    ["--old-secrets", ["--old-secrets"]],
  ])("passes the commit as one argument, with the choice '%s'", (choice, flags) => {
    const commit = `a"; echo b; $(echo c) 'd' *`;

    const { stdout } = spawnSync(
      "bash",
      ["-ec", `pnpm() { printf '%s\\n' "$@"; }\n${command?.run ?? ""}`],
      { encoding: "utf8", env: { COMMIT: commit, OLD_SECRETS: choice, PATH: process.env["PATH"] } },
    );

    const args = ["exec", "vp", "run", "rollback", commit, "--yes", ...flags];

    expect(stdout.trimEnd().split("\n")).toEqual(args);
  });
});

describe("the deploy job", () => {
  it("looks for a rollback before any other step, for a minute at most", () => {
    expect(guard).toBeDefined();
    expect(deploy.steps[0]).toBe(guard);
    expect(guard?.["timeout-minutes"]).toBe(1);
    expect(guard).not.toHaveProperty("if");
    expect(guard).not.toHaveProperty("continue-on-error");
  });

  it("may only read the repo and its runs, and gives the guard no other token", () => {
    expect(deploy.permissions).toEqual({ contents: "read", actions: "read" });
    expect(guard?.env).toEqual({ GH_TOKEN: "${{ github.token }}" });
    expect(guard?.run).not.toContain("${{");
    expect(JSON.stringify(guard)).not.toMatch(/\bsecrets\b/iu);
  });

  it("runs only the one command to deploy, after the guard and the install", () => {
    expect(deploy.steps.flatMap(({ run }) => (run === undefined ? [] : [run]))).toEqual([
      guard?.run,
      "pnpm install --frozen-lockfile",
      COMMAND,
    ]);
    expect(deploy.steps.flatMap(({ uses }) => uses?.split("@")[0] ?? [])).toEqual([
      "actions/checkout",
      "pnpm/action-setup",
      "actions/setup-node",
      "actions/upload-artifact",
    ]);
  });

  it("takes nothing from the cache, which jobs without the secrets write", () => {
    expect(
      deploy.steps.filter(
        ({ uses = "", with: input = {} }) => uses.startsWith("actions/cache") || "cache" in input,
      ),
    ).toEqual([]);
  });

  it("gives every secret to that command, and to no other step", () => {
    expect(names).toEqual(expect.arrayContaining([...declared]));
    expect(deployStep?.env).toMatchObject(
      Object.fromEntries(
        ["CLOUDFLARE_API_TOKEN", ...names].map((name) => [name, `\${{ secrets.${name} }}`]),
      ),
    );

    const { steps, ...job } = deploy;

    expect(JSON.stringify([job, steps.filter((step) => step !== deployStep)])).not.toMatch(
      /\bsecrets\b/iu,
    );
  });

  it("has the older commits, which the check compares the migrations with", () => {
    const checkout = deploy.steps.find(({ uses }) => uses?.startsWith("actions/checkout@"));

    expect(checkout?.with).toMatchObject({ "fetch-depth": 0 });
  });

  it("waits for the one check that needs every other job, and does not run after a failure", () => {
    expect(deploy.needs).toBe("checks-passed");
    expect(deploy.if).toContain("vars.DEPLOY_ENABLED == 'true'");
    expect(deploy.if).toContain("github.ref == 'refs/heads/main'");
    expect(deploy.if).toContain("github.event_name == 'push'");
    expect(deploy.if).not.toMatch(/\b(?:always|failure|cancelled|success)\s*\(/u);

    expect(gate.needs).toEqual(
      Object.keys(jobs).filter((name) => !["checks-passed", "deploy"].includes(name)),
    );
    expect(gate.if).toBe("always()");
    expect(gate.steps).toHaveLength(1);
    expect(gate.steps[0]?.run).toBe('test "$ALL_PASSED" = "true"');
    expect(gate.steps[0]?.env?.["ALL_PASSED"]).toBe(
      `\${{ ${["failure", "cancelled", "skipped"]
        .map((result) => `!contains(needs.*.result, '${result}')`)
        .join(" && ")} }}`,
    );
  });

  it("keeps what the new version answered for 14 days, also after a failure", () => {
    const uploads = Object.values(jobs)
      .flatMap(({ steps }) => steps)
      .filter(({ uses }) => uses?.startsWith("actions/upload-artifact@"));

    expect(deploy.steps.at(-1)).toMatchObject({
      if: "always()",
      with: { path: "apps/app/deploy-verify.json", "retention-days": 14 },
    });
    expect(uploads).toContain(deploy.steps.at(-1));
    expect(new Set(uploads.map(({ uses }) => uses)).size).toBe(1);
  });
});
