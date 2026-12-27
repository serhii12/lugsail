import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startCloudflareApi } from "../support/cloudflare-api.ts";
import { createProduct, type Product, SECRETS } from "../support/cloudflare-product.ts";

// Each one starts a real program.
vi.setConfig({ testTimeout: 30_000 });

let product: Product;

beforeEach(() => {
  product = createProduct();
});

afterEach(() => {
  product.remove();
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

describe("a deploy that does not end well", () => {
  it("fails when the new version is live but its cron or domain is not, though it answers", async () => {
    product.onCf(
      "deploy",
      `echo '{"deployments":[{"versions":[{"version_id":"v2"}]}]}' > "$HERE/deployments"
echo '[{"id":"v2"},{"id":"v1"}]' > "$HERE/versions"
exit 1`,
    );

    const { status, output } = await product.run("deploy-run", { args: ["--yes"] });

    expect(status).toBe(1);
    expect(names()).toEqual(["build", "migrate", "deploy", "verify"]);
    expect(output).toContain("The stand-in check is ready.");
    // Last, so that the good news of the check is not the end of it.
    expect(output.trim().split("\n").at(-1)).toMatch(/cron.+before you try again/u);
  });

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
});

const withSubscriptions = async (
  subscriptions: ReadonlyArray<{ state: string; rate_plan: { id: string } }>,
  typed: string,
) => {
  const api = await startCloudflareApi();

  try {
    api.answer("/subscriptions", subscriptions);

    return await product.run("deploy-run", {
      typed,
      env: { CLOUDFLARE_API_BASE_URL: api.env["CLOUDFLARE_API_BASE_URL"] ?? "" },
    });
  } finally {
    await api.stop();
  }
};

describe("the plan of the account", () => {
  it("stops a deploy on Workers Free before any write", async () => {
    const { status, output } = await withSubscriptions([], "yes");

    expect(status).toBe(1);
    expect(output).toContain("Workers Paid");
    expect(output).toContain("Not ready to deploy");
    expect(product.calls()).toEqual([]);
  });

  it("is no topic on Workers Paid", async () => {
    const { status, output } = await withSubscriptions(
      [{ state: "Paid", rate_plan: { id: "WORKERS_PAID" } }],
      "yes",
    );

    expect(status).toBe(0);
    expect(output).not.toContain("Workers Paid");
  });

  it("is in the question when the token cannot see it", async () => {
    const { output } = await product.run("deploy-run", { typed: "no" });

    expect(output).toContain("Not checked: whether the account has the Workers Paid plan.");
    expect(output).toMatch(/need Workers Paid.*Type yes/u);
  });
});
