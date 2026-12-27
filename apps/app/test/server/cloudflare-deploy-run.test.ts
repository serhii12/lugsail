import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

const APP_DIR = join(import.meta.dirname, "../..");

const { scripts } = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8"));

// The real commands, with no account. `--yes` must not get past a problem.
it.each([
  ["deploy", "--yes"],
  ["deploy:check", ""],
])("%s %s names what is missing, and goes no further", (script, flag) => {
  const [command = "", ...args] = `${scripts[script]} ${flag}`.trim().split(" ");

  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: APP_DIR,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "" },
  });

  expect(status).toBe(1);
  expect(stderr).toContain("Not ready to deploy");
  expect(stderr).toContain("CLOUDFLARE_API_TOKEN has no value.");
  expect(stdout).toContain("Not checked: whether the account has the Workers Paid plan.");
  expect(stdout).not.toContain("Ready to deploy.");
  expect(stdout).not.toContain("Commit ");
});
