import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { APP_DIR } from "../../hosting/cloudflare/cf.ts";
import { createProduct, SECRETS } from "../support/cloudflare-product.ts";

const DATABASES = readdirSync(join(APP_DIR, "database")).filter((name) =>
  existsSync(join(APP_DIR, "database", name, "cloudflare/secrets.ts")),
);

// Fails on each file of a feature, as if all of them were broken.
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

// The real program, with a stand-in for `cf` and for the check.
it("runs one deployment with cf, then the check, and builds and migrates nothing", async () => {
  const product = createProduct({ CLOUDFLARE_ACCOUNT_ID: "account" });

  try {
    const older = product.git("rev-parse", "HEAD");
    const tag = JSON.stringify({ "workers/tag": older });

    // There is no build, and a person is in the middle of an edit.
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
