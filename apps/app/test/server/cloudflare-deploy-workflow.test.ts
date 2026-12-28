import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { parse } from "yaml";

import cloudflareConfig from "../../cloudflare.config.ts";
import { secretNames } from "../../hosting/cloudflare/deploy-rules.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";

// Each one of the first part starts a real program.
vi.setConfig({ testTimeout: 30_000 });

const Texts = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]));

const Step = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  uses: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(Schema.String),
  if: Schema.optionalKey(Schema.String),
  env: Schema.optionalKey(Texts),
  with: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

const Job = Schema.Struct({
  if: Schema.optionalKey(Schema.String),
  needs: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  env: Schema.optionalKey(Texts),
  steps: Schema.Array(Step),
});

const { jobs } = Schema.decodeUnknownSync(
  Schema.Struct({ jobs: Schema.Record(Schema.String, Job) }),
)(parse(readFileSync(join(import.meta.dirname, "../../../../.github/workflows/ci.yml"), "utf8")));

const deploy = jobs["deploy"]!;
const gate = jobs["checks-passed"]!;

const COMMAND = 'pnpm exec vp run deploy --yes "${GITHUB_SHA}"';

const deployStep = deploy.steps.find(({ run }) => run === COMMAND);

const declared = secretNames(cloudflareConfig({ mode: "production", isPreview: false }).worker.env);

// Every secret that a setting can turn on.
const names = [
  "AUTH_CLIENT_SECRET",
  "TURNSTILE_SECRET_KEY",
  "RESEND_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
] as const;

// The real command, with what the step gives it.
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

  // Copies the file with the secrets out, and ends as `cf` would.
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
    // GitHub gives an empty text for a secret that nobody set.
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

describe("the deploy job", () => {
  it("runs only the one command to deploy, after the install", () => {
    expect(deploy.steps.flatMap(({ run }) => (run === undefined ? [] : [run]))).toEqual([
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

  // A job with a status function such as always() also runs after a job that failed.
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
