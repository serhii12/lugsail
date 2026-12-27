import { execFile, execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import cloudflareConfig from "../../cloudflare.config.ts";
import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import { activeDatabase } from "../support/adapter.ts";
import { copyApp } from "../support/app-copy.ts";
import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";

vi.setConfig({ testTimeout: 30_000 });

const PLANS = "/subscriptions?per_page=50";
const HTTPS = "/zones/zone-1/settings/always_use_https";

const [DOMAIN = "", PROJECT = ""] = PLACEHOLDERS;

const finished = (text: string) =>
  text.replaceAll(DOMAIN, "harbor.example").replaceAll(PROJECT, "harbor");

const { worker } = cloudflareConfig({ mode: "production", isPreview: false });

// Has the form of a real one where the check looks at it.
const SECRETS = {
  AUTH_CLIENT_SECRET: "secret",
  TURNSTILE_SECRET_KEY: "secret",
  RESEND_API_KEY: "secret",
  STRIPE_SECRET_KEY: ["rk", "live", "0"].join("_"),
  STRIPE_WEBHOOK_SECRET: ["whsec", "0"].join("_"),
};

let app: string;
let api: CloudflareApi;

// An app with finished settings, on an account where everything is right.
beforeEach(async () => {
  app = copyApp();

  for (const file of ["cloudflare.config.ts", "settings.ts"]) {
    writeFileSync(join(app, file), finished(readFileSync(join(app, file), "utf8")));
  }

  // The database has checks and tests of its own.
  writeFileSync(
    join(app, `database/${activeDatabase}/cloudflare/deploy.ts`),
    `export const deployOf = () => ({
  missing: undefined,
  secrets: [],
  check: async () => ({ problems: [], notes: [], migrateTo: undefined }),
  migrate: async () => {},
});\n`,
  );

  // The check of the migrations asks Git. A hook sets GIT_DIR, so none of its environment goes along.
  execFileSync("git", ["init", "--quiet"], { cwd: app, env: { PATH: process.env["PATH"] } });

  api = await startCloudflareApi();
  api.answer(PLANS, [{ state: "Paid", rate_plan: { public_name: "Workers Paid" } }]);
  api.answer(HTTPS, { value: "on" });

  for (const domain of worker.domains) {
    api.answer(`/workers/domains?hostname=${finished(domain)}`, [
      { service: finished(worker.name), zone_id: "zone-1" },
    ]);
  }
});

afterEach(async () => {
  await api.stop();
  rmSync(app, { recursive: true, force: true });
});

// The real command. Not a synchronous one, because the API answers from this process.
const check = () =>
  new Promise<{ status: number | string | null | undefined; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ["hosting/cloudflare/deploy-check.ts"],
      { cwd: app, env: { PATH: process.env["PATH"], ...SECRETS, ...api.env } },
      (error, stdout, stderr) => {
        resolve({ status: error === null ? 0 : error.code, output: stdout + stderr });
      },
    );
  });

it("passes an account with Workers Paid", async () => {
  expect(await check()).toEqual({ status: 0, output: "Ready to deploy.\n" });
});

it("refuses a Free account", async () => {
  api.answer(PLANS, []);

  const { status, output } = await check();

  expect(status).toBe(1);
  expect(output).toContain("- The Cloudflare account has no Workers Paid plan.");
  expect(output).not.toContain("Ready to deploy.");
});

it("refuses while Cloudflare cannot say what the plan is", async () => {
  api.fail(PLANS, 503);

  const { status, output } = await check();

  expect(status).toBe(1);
  expect(output).toContain("Try again");
});

it("prints what a person has to look at, and stops nothing", async () => {
  api.fail(PLANS, 403);
  api.answer(HTTPS, { value: "off" });

  const { status, output } = await check();

  expect(status).toBe(0);
  expect(output).toContain("Not checked: whether the account has the Workers Paid plan.");
  expect(output).toContain('Warning: "Always Use HTTPS" is off');
});

it("refuses a setting that no rule at the edge can hold", async () => {
  const settings = join(app, "settings.ts");

  writeFileSync(
    settings,
    readFileSync(settings, "utf8").replace("challengeCountries: []", 'challengeCountries: ["de"]'),
  );

  const { status, output } = await check();

  expect(status).toBe(1);
  expect(output).toContain("The setting EDGE.challengeCountries must have codes");
});
