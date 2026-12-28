import { mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type CloudflareApi, startCloudflareApi } from "../support/cloudflare-api.ts";
import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";

// Each one starts a real program.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const PLANS = "/subscriptions?per_page=50";
const DOMAINS = "/workers/domains?hostname=app.harbor.invalid";

let api: CloudflareApi;
let product: Product;

beforeAll(async () => {
  api = await startCloudflareApi();
  product = createProduct(api.env);

  return async () => {
    await api.stop();
    product.remove();
  };
});

// An account that says "not found" to each question that a test does not answer.
beforeEach(() => {
  api.reset();
  product.reset();
});

const names = () => product.calls().map((call) => call.split(" ")[0]);

const NO_ACCOUNT = { CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" };

// `--yes` must not get past a problem.
it.each(["deploy-run", "deploy-check"] as const)(
  "%s names what is missing, and goes no further",
  async (script) => {
    const args = script === "deploy-run" ? ["--yes"] : [];
    const { status, output } = await product.run(script, { args, env: NO_ACCOUNT });

    expect(status).toBe(1);
    expect(output).toContain("Not ready to deploy");
    expect(output).toContain("CLOUDFLARE_API_TOKEN has no value.");
    expect(output).toContain("Not checked: whether the account has the Workers Paid plan.");
    expect(product.calls()).toEqual([]);
  },
);

it.each(["deploy-run", "deploy-check"] as const)(
  "%s refuses while the database is not made",
  async (script) => {
    product.withoutDatabase();

    const args = script === "deploy-run" ? ["--yes"] : [];
    const { status, output } = await product.run(script, { args });

    expect(status).toBe(1);
    expect(output).toContain("Not made yet: stand-in database");
    expect(product.calls()).toEqual([]);
  },
);

describe("a deploy by hand", () => {
  it("builds, migrates, ships the commit that is checked out, and waits for it", async () => {
    const { status, output } = await product.run("deploy-run", { typed: "yes" });
    const commit = product.git("rev-parse", "HEAD");

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(names()).toEqual(["build", "migrate", "deploy", "verify"]);
    expect(product.calls()[2]).toContain(`--no-provision --tag ${commit} --message ${commit} `);
    expect(product.calls()[3]).toBe(`verify ${commit}`);
  });

  it.each(["no", "", undefined])("changes nothing after the answer %j", async (typed) => {
    const { status, output } = await product.run(
      "deploy-run",
      typed === undefined ? {} : { typed },
    );

    expect(status).toBe(1);
    expect(output).toContain("Nothing was deployed.");
    expect(product.calls()).toEqual([]);
  });

  it("changes nothing with a file that is in no commit", async () => {
    product.write("src/draft.ts", "export {};\n");

    const { status, output } = await product.run("deploy-run", { args: ["--yes"] });

    expect(status).toBe(1);
    expect(output).toContain("Commit or undo your changes first.");
    expect(product.calls()).toEqual([]);
  });

  it.each([
    ["an edit", () => product.write("migrations/standin/0001_init.sql", "SELECT 1;\n")],
    ["a commit", () => product.git("commit", "--quiet", "--allow-empty", "--message", "y")],
  ])("does not even build after %s while it asked", async (_name, atQuestion) => {
    const { status, output } = await product.run("deploy-run", { typed: "yes", atQuestion });

    expect(status).toBe(1);
    expect(output).toContain("changed since you were asked");
    expect(product.calls()).toEqual([]);
  });

  it("migrates nothing after an edit during the build", async () => {
    product.onCf("build", `echo "// late" >> "${product.app}/settings.ts"`);

    const { status, output } = await product.run("deploy-run", { args: ["--yes"] });

    expect(status).toBe(1);
    expect(output).toContain("changed since you were asked");
    expect(names()).toEqual(["build"]);
  });

  it("sends no migration that the running release could not bear", async () => {
    product.write(
      "migrations/standin/0002_rename.sql",
      "ALTER TABLE notes RENAME TO renamed_notes;\n",
    );
    product.git("add", "--all");
    product.git("commit", "--quiet", "--message", "y");

    const { status, output } = await product.run("deploy-run", { args: ["--yes"] });

    expect(status).toBe(1);
    expect(output).toContain("standin/0002_rename.sql: ALTER TABLE notes RENAME");
    expect(product.calls()).toEqual([]);
  });
});

describe("a deploy that names its commit", () => {
  it("goes out when that one is checked out", async () => {
    const commit = product.git("rev-parse", "HEAD");
    const { status } = await product.run("deploy-run", { args: ["--yes", commit] });

    expect(status).toBe(0);
    expect(names()).toEqual(["build", "migrate", "deploy", "verify"]);
  });

  it("changes nothing when another one is checked out", async () => {
    const older = product.git("rev-parse", "HEAD");

    product.git("commit", "--quiet", "--allow-empty", "--message", "y");

    const { status, output } = await product.run("deploy-run", { args: ["--yes", older] });

    expect(status).toBe(1);
    expect(output).toContain(`is checked out, and not ${older}. Nothing was deployed.`);
    expect(product.calls()).toEqual([]);
  });
});

describe("a deploy that does not end well", () => {
  // Such as Ctrl-C, or a run on GitHub that somebody cancels.
  it.each(["INT", "TERM"])("leaves no secret on the disk after the signal %s", async (signal) => {
    const temporary = mkdtempSync(join(product.app, "node_modules/tmp-"));

    product.onCf(
      "deploy",
      `ls "$SECRETS" >> "$HERE/calls"; kill -${signal} $PPID; while kill -0 $PPID 2>/dev/null; do sleep 0.01; done`,
    );

    const { status } = await product.run("deploy-run", {
      args: ["--yes"],
      env: { TMPDIR: temporary },
    });

    expect(status).toBe(null);
    expect(product.calls().at(-1)).toMatch(/\/release-\w+\/secrets\.json$/u);
    expect(product.calls().at(-1)).toContain(temporary);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it.each([
    ["a person", {}],
    ["the pipeline", { CI: "true" }],
  ])(
    "fails for %s when the new version is live but its cron or domain is not, though it answers",
    async (_name, env) => {
      product.onCf(
        "deploy",
        `echo '{"deployments":[{"versions":[{"version_id":"v2"}]}]}' > "$HERE/deployments"
echo '[{"id":"v2"},{"id":"v1"}]' > "$HERE/versions"
exit 1`,
      );

      const { status, output } = await product.run("deploy-run", { args: ["--yes"], env });

      expect(status).toBe(1);
      expect(names()).toEqual(["build", "migrate", "deploy", "verify"]);
      expect(output).toContain("The stand-in check is ready.");
      // Last, so that the good news of the check is not the end of it.
      expect(output.trim().split("\n").at(-1)).toMatch(/cron.+before you try again/u);
    },
  );

  it("fails when Cloudflare refused the upload, though the old version has the same commit", async () => {
    const tag = JSON.stringify({ "workers/tag": product.git("rev-parse", "HEAD") });

    product.onCf("deploy", "exit 1");
    product.onCf("build", `echo '[{"id":"v1","annotations":${tag}}]' > "$HERE/versions"`);

    const { status, output } = await product.run("deploy-run", { args: ["--yes"] });

    expect(status).toBe(1);
    expect(output).toContain("Failed: Put the build in front of visitors.");
    expect(names()).toEqual(["build", "migrate", "deploy"]);
  });
});

describe("what a deploy shows and hands on", () => {
  it("prints no secret that cf prints", async () => {
    product.onCf("build", `echo "build says ${SECRETS.STAND_IN_URL}"`);
    product.onCf(
      "deploy",
      `echo "token $CLOUDFLARE_API_TOKEN" >&2; cat "$SECRETS"; echo "cf says no"; exit 1`,
    );

    const { output } = await product.run("deploy-run", { args: ["--yes"] });

    expect(output).toContain("cf says no");
    expect(output).toContain("<CLOUDFLARE_API_TOKEN>");
    expect(Object.values(SECRETS).filter((secret) => output.includes(secret))).toEqual([]);
  });

  it("gives cf nothing else of the shell", async () => {
    const { status } = await product.run("deploy-run", {
      args: ["--yes"],
      env: { UNRELATED_SHELL_KEY: "marked" },
    });

    expect(status).toBe(0);
    expect(product.envOf("deploy")).toContain(SECRETS.CLOUDFLARE_API_TOKEN);

    for (const command of ["build", "deploy", "workers"]) {
      expect(product.envOf(command)).not.toContain("marked");
    }

    expect(product.envOf("build")).not.toContain("planted");
  });

  // The secrets of the Worker go in a file, and the ones of the database to its driver.
  it("gives cf the account and no other secret, and git none at all", async () => {
    const { status } = await product.run("deploy-run", { args: ["--yes"] });

    expect(status).toBe(0);
    expect(names()).toEqual(["build", "migrate", "deploy", "verify"]);

    const { CLOUDFLARE_API_TOKEN: token, ...others } = SECRETS;
    const [cf, git] = [product.envsOf("cf"), product.envsOf("git")];

    expect(cf).toContain(token);
    expect(Object.values(others).filter((secret) => cf.includes(secret))).toEqual([]);
    expect(Object.values(SECRETS).filter((secret) => git.includes(secret))).toEqual([]);
  });
});

const NO_PLAN = "has no Workers Paid plan";

const onPlans = (...plans: ReadonlyArray<Readonly<Record<string, string>>>) =>
  api.answer(
    PLANS,
    plans.map((plan) => ({ state: "Paid", rate_plan: plan })),
  );

describe("the plan of the account", () => {
  it.each([
    ["on Workers Free", () => api.answer(PLANS, []), NO_PLAN],
    ["with only the ID of the Free plan", () => onPlans({ id: "WORKERS_FREE" }), NO_PLAN],
    ["on a longer Free name", () => onPlans({ public_name: "Workers Free Plan" }), NO_PLAN],
    [
      "on Workers Free with a product for Workers",
      () => onPlans({ public_name: "Workers Free" }, { public_name: "Analytics for Workers" }),
      NO_PLAN,
    ],
    ["while Cloudflare is down", () => api.fail(PLANS, 503), "Try again in a few minutes."],
  ])("lets nothing migrate or ship %s, with the same words in both", async (_name, set, why) => {
    set();

    const deploy = await product.run("deploy-run", { args: ["--yes"] });
    const check = await product.run("deploy-check");

    expect(deploy.status).toBe(1);
    expect(deploy.output).toContain("Not ready to deploy");
    expect(deploy.output).toContain(why);
    expect(check).toEqual(deploy);
    expect(product.calls()).toEqual([]);
  });

  it("is no topic on Workers Paid", async () => {
    api.answer(PLANS, [{ state: "Paid", rate_plan: { public_name: "Workers Paid" } }]);

    const { status, output } = await product.run("deploy-run", { typed: "yes" });

    expect(status).toBe(0);
    expect(output).not.toContain("Workers Paid");
  });

  it("is in the question when the token cannot see it", async () => {
    const { output } = await product.run("deploy-run", { typed: "no" });

    expect(output).toContain("Not checked: whether the account has the Workers Paid plan.");
    expect(output).toMatch(/need Workers Paid.*Type yes/u);
  });
});

describe("the hostname", () => {
  it("lets nothing migrate or ship while Cloudflare cannot say who has it", async () => {
    api.fail(DOMAINS, 503);

    const deploy = await product.run("deploy-run", { args: ["--yes"] });

    expect(deploy.status).toBe(1);
    expect(deploy.output).toContain("whether app.harbor.invalid is in use");
    expect(await product.run("deploy-check")).toEqual(deploy);
    expect(product.calls()).toEqual([]);
  });

  it("is in the question when the token cannot see who has it", async () => {
    api.fail(DOMAINS, 403);
    api.answer(PLANS, [{ state: "Paid", rate_plan: { public_name: "Workers Paid" } }]);

    const { output } = await product.run("deploy-run", { typed: "no" });

    expect(output).toMatch(/app\.harbor\.invalid.*takes it over.*Type yes/u);
    expect(output).not.toMatch(/need Workers Paid.*Type yes/u);
  });

  it("is in the question next to the plan when the token sees neither", async () => {
    api.fail(DOMAINS, 403);
    api.fail(PLANS, 403);

    const { output } = await product.run("deploy-run", { typed: "no" });

    expect(output).toMatch(/need Workers Paid.*app\.harbor\.invalid.*takes it over.*Type yes/u);
  });

  it("is not in the question when this Worker has it", async () => {
    api.answer(DOMAINS, [{ service: product.worker, zone_id: "zone-1" }]);

    const { status, output } = await product.run("deploy-run", { typed: "yes" });

    expect(status).toBe(0);
    expect(output).not.toContain("takes it over");
  });
});

it("warns in both commands that plain http stays plain, and stops nothing", async () => {
  api.answer(DOMAINS, [{ service: product.worker, zone_id: "zone-1" }]);
  api.answer("/zones/zone-1/settings/always_use_https", { value: "off" });

  const warning = 'Warning: "Always Use HTTPS" is off';
  const deploy = await product.run("deploy-run", { args: ["--yes"] });
  const check = await product.run("deploy-check");

  expect([deploy.status, check.status]).toEqual([0, 0]);
  expect(deploy.output).toContain(warning);
  expect(check.output).toContain(warning);
});
