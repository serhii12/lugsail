import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { APP_DIR, CF } from "../../hosting/cloudflare/cf.ts";
import { createCertificate } from "../support/certificate.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";
import { serve, stopServer } from "../support/cloudflare-verify.ts";

const DATABASES = readdirSync(join(APP_DIR, "database")).filter((name) =>
  existsSync(join(APP_DIR, "database", name, "cloudflare/secrets.ts")),
);

const hookFor = (database: string) => `
import { registerHooks } from "node:module";

registerHooks({
  resolve: (name, context, next) => {
    const [, file] = name.split("#database/");
    const found = next(file === undefined ? name : "${APP_DIR}/database/${database}/" + file + ".ts", context);

    if (found.url.includes("/src/server/business/")) throw new Error("It loads " + found.url);

    return found;
  },
});
`;

it.each(DATABASES)("loads no code of a feature, with %s", (database) => {
  const hook = `data:text/javascript,${encodeURIComponent(hookFor(database))}`;

  const { status, stderr } = spawnSync(
    process.execPath,
    ["--import", hook, "hosting/cloudflare/rollback.ts", "abc"],
    { cwd: APP_DIR, encoding: "utf8", env: { PATH: process.env["PATH"] } },
  );

  expect(stderr).toBe("CLOUDFLARE_API_TOKEN has no value in your shell. Nothing changed.\n");
  expect(status).toBe(1);
});

it("runs one deployment with cf, then the check, and builds and migrates nothing", async () => {
  const product = createProduct({ CLOUDFLARE_ACCOUNT_ID: "account" });

  try {
    const older = product.git("rev-parse", "HEAD");
    const tag = JSON.stringify({ "workers/tag": older });

    product.write("src/server/business/auth/auth.ts", "export const = ;\n");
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

const envOf = (event: string) => ({
  CI: "true",
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: event,
});

it("runs on GitHub only when a person started the workflow, and needs --yes there", async () => {
  const product = createProduct({ CLOUDFLARE_ACCOUNT_ID: "account" });

  try {
    const older = product.git("rev-parse", "HEAD");
    const tag = JSON.stringify({ "workers/tag": older });

    product.live("v1");
    product.setVersions(`[{"id":"v1"},{"id":"v0","annotations":${tag}}]`);

    const byHand = envOf("workflow_dispatch");

    const others = [
      envOf("push"),
      envOf("schedule"),
      envOf("Workflow_Dispatch"),
      envOf(" workflow_dispatch"),
      envOf("workflow_dispatch_x"),
      { ...byHand, GITHUB_ACTIONS: "" },
    ];

    const refused = await Promise.all(
      others.map((env) => product.run("rollback", { args: [older, "--yes"], env })),
    );

    const typed = await product.run("rollback", { args: [older], env: byHand, typed: "yes" });

    expect(refused.map(({ status }) => status)).toEqual(others.map(() => 1));
    expect(typed).toMatchObject({ status: 2, stdout: "" });
    expect(product.calls()).toEqual([]);

    const done = await product.run("rollback", { args: [older, "--yes"], env: byHand });

    expect(done).toMatchObject({ status: 0 });
    expect(product.calls()).toHaveLength(2);
  } finally {
    product.remove();
  }
}, 30_000);

describe("with a config that may be broken", () => {
  const VERIFY = "hosting/cloudflare/deploy-verify.ts";

  let api: CloudflareApi;
  let product: Product;
  let older: string;

  beforeAll(async () => {
    api = await startCloudflareApi();
    product = createProduct(api.env);
    older = product.git("rev-parse", "HEAD");
    product.write(VERIFY, readFileSync(join(APP_DIR, VERIFY), "utf8"));
    // The real one, because it loads cloudflare.config.ts too.
    product.write("node_modules/.bin/cf", `#!/bin/bash\nexec "${CF}" "$@"\n`);
  });

  beforeEach(() => {
    api.reset();
  });

  afterAll(async () => {
    product.remove();
    await api.stop();
  });

  const rollback = (...args: ReadonlyArray<string>) =>
    product.run("rollback", { args: [older, "--yes", ...args], env: api.env });

  const holdVersions = (worker: string): ReadonlyArray<string> => {
    const bodies: string[] = [];

    api.answer(`/workers/workers/${worker}/versions?per_page=100`, [
      { id: "v1", number: 2 },
      { id: "v0", number: 1, annotations: { "workers/tag": older } },
    ]);
    api.serve(`/workers/scripts/${worker}/deployments`, async ({ method, body }) => {
      if (method === "POST") {
        bodies.push(body);
      }

      return { status: 200, result: { deployments: [{ versions: [{ version_id: "v1" }] }] } };
    });

    return bodies;
  };

  it.each(["cloudflare.config.ts", "settings.ts"])(
    "needs the two flags when %s throws, and then checks the release too",
    async (file) => {
      const certificate = createCertificate("localhost");
      const whole = readFileSync(join(product.app, file), "utf8");
      const bodies = holdVersions("other-name");

      try {
        const origin = await serve([{ version: older }], { certificate });

        product.write(file, `${whole}\nthrow new Error("planted-fault");\n`);

        const without = await rollback();

        expect(without).toMatchObject({ status: 2, stdout: "" });
        expect(without.stderr).toMatch(/^cloudflare\.config\.ts or settings\.ts does not load/u);
        expect(without.stderr).toContain("--worker <name> --origin <https://...>");
        expect(without.stderr).not.toContain("planted-fault");
        expect(api.asked()).toEqual([]);

        const done = await product.run("rollback", {
          args: ["--worker", "other-name", older, `--origin=${origin}`],
          env: { ...api.env, NODE_EXTRA_CA_CERTS: certificate.file },
          typed: "yes",
        });

        expect(done.stderr).toContain(`Version ${older} is ready at ${origin}.`);
        expect(JSON.parse(done.stdout)).toEqual({ commit: older, changed: true });
        expect(done.status).toBe(0);
        expect(bodies).toEqual([expect.stringContaining('"version_id":"v0"')]);
        expect(Object.values(SECRETS).filter((secret) => done.output.includes(secret))).toEqual([]);
      } finally {
        product.write(file, whole);
        stopServer();
        certificate.dispose();
      }
    },
    60_000,
  );

  it.each([
    ["no name", "cloudflare.config.ts", /(?<=production: \{\s+name: )"[^"]+"/u, "undefined"],
    ["an origin that is no text", "settings.ts", /(?<=PRODUCTION_ORIGIN = )"[^"]+"/u, "{}"],
  ])("asks Cloudflare nothing when the config holds %s", async (_name, file, value, wrong) => {
    const whole = readFileSync(join(product.app, file), "utf8");

    holdVersions(product.worker);
    holdVersions("undefined");

    try {
      product.write(file, whole.replace(value, wrong));

      const { status, stderr } = await rollback();

      expect({ status, asked: api.asked() }).toEqual({ status: 2, asked: [] });
      expect(stderr).toContain("--worker <name> --origin <https://...>");
    } finally {
      product.write(file, whole);
    }
  });

  const WORKER = ["--worker", "harbor"];
  const ORIGIN = ["--origin", "https://app.example"];

  it.each([
    ["no worker", ORIGIN],
    ["a worker with no value, at the end", [...ORIGIN, "--worker"]],
    ["a worker with no value, before the origin", ["--worker", ...ORIGIN]],
    ["an empty worker", ["--worker", "", ...ORIGIN]],
    ["a worker that is a flag", ["--worker=--help", ...ORIGIN]],
    ["a worker with a command in it", ["--worker", "harbor;id", ...ORIGIN]],
    ["a worker with a capital", ["--worker", "Harbor", ...ORIGIN]],
    ["no origin", WORKER],
    ["an origin with no value, at the end", [...WORKER, "--origin"]],
    ["an origin with no value, before the worker", ["--origin", ...WORKER]],
    ["an origin with no scheme", [...WORKER, "--origin", "app.example"]],
    ["an origin of plain http", [...WORKER, "--origin", "http://app.example"]],
    ["an origin with a path", [...WORKER, "--origin", "https://app.example/path"]],
    ["an origin with a user", [...WORKER, "--origin", "https://me@app.example"]],
  ])("asks Cloudflare nothing for %s", async (_name, flags) => {
    const { status, stderr } = await rollback(...flags);

    expect(status).toBe(2);
    expect(stderr).toMatch(/^Give --worker and --origin together: /u);
    expect(api.asked()).toEqual([]);
  });
});
