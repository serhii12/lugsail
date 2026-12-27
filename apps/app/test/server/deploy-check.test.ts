import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vite-plus/test";

const APP = join(import.meta.dirname, "../..");

const PARTS = [
  "scripts",
  "database",
  "hosting",
  "migrations",
  "src",
  // only: cloudflare
  "cloudflare.config.ts",
  // end
  "settings.ts",
  "package.json",
];

const COSTLY_ACTION = `import { Schema } from "effect";
import { action } from "../action/action.ts";

export const actions = {
  probe: action({
    name: "probe_cost",
    does: "Cost money.",
    allowed: "anyone",
    costs: true,
    input: Schema.Struct({}),
    output: Schema.Null,
    refuses: [],
  }),
};
`;

let app: string;

beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "deploy-check-"));

  for (const part of PARTS) {
    cpSync(join(APP, part), join(app, part), { recursive: true });
  }

  symlinkSync(join(APP, "node_modules"), join(app, "node_modules"));
  mkdirSync(join(app, "src/server/business/probe"));
  writeFileSync(join(app, "src/server/business/probe/probe.ts"), COSTLY_ACTION);
});

afterEach(() => {
  rmSync(app, { recursive: true, force: true });
});

// The real command, in a copy of the app that has a public action that costs money.
const check = (botCheck: boolean) => {
  const settings = readFileSync(join(app, "settings.ts"), "utf8");

  writeFileSync(
    join(app, "settings.ts"),
    settings.replace(/BOT_CHECK: boolean = \w+/u, `BOT_CHECK: boolean = ${botCheck}`),
  );

  const { scripts } = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
  const [command, ...args] = String(scripts["deploy:check"]).split(" ");

  const { status, stderr } = spawnSync(command ?? "", args, {
    cwd: app,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "" },
  });

  return { status, stderr };
};

it("refuses a public action that costs money, but only while the check against bots is off", () => {
  const problem = "The public action probe_cost costs money";

  const off = check(false);

  expect(off.status).toBe(1);
  expect(off.stderr).toContain(problem);

  const on = check(true);

  // Still not ready, for other reasons, so the check did run.
  expect(on.stderr).toContain("Not ready to deploy");
  expect(on.stderr).not.toContain(problem);
});
