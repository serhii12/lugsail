import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { filesOnDisk } from "./folder.ts";

const TEMPLATE = join(import.meta.dirname, "../..");
const { values } = parseArgs({ options: { db: { type: "string", default: "" } } });

if (!["d1", "postgres"].includes(values.db)) {
  throw new Error("Usage: node scripts/init/check-copy.ts --db postgres|d1");
}

// New for each run, so the cleanup reaches nothing else. As long as the script allows, so the
// limits of Postgres are tested too.
const name = `copy-${randomBytes(8).toString("hex")}-with-a-long-name-xx`;
const copy = mkdtempSync(join(tmpdir(), `${name}-`));
let startedContainers = false;

const run = (command: string, env: NodeJS.ProcessEnv = {}): void => {
  console.log(`\n$ ${command}`);

  const { status } = spawnSync(command, {
    cwd: copy,
    env: { ...process.env, ...env },
    shell: true,
    stdio: ["ignore", "inherit", "inherit"],
  });

  if (status !== 0) {
    throw new Error(`This failed in a new project: ${command}`);
  }
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer().once("error", reject);

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      server.close(() => resolve(Object(address).port));
    });
  });

// The template's own containers and servers can stay up.
const moveToFreePorts = async (): Promise<void> => {
  const ports = await Promise.all(
    ["15432", "16432", "4173"].map(async (port) => [port, String(await freePort())] as const),
  );

  for (const [path, text] of filesOnDisk(copy)) {
    if (/\.(?:ts|yaml)$/u.test(path) && path !== "pnpm-lock.yaml") {
      writeFileSync(
        join(copy, path),
        ports.reduce((moved, [from, to]) => moved.replaceAll(from, to), text),
      );
    }
  }
};

try {
  for (const path of filesOnDisk(TEMPLATE).keys()) {
    cpSync(join(TEMPLATE, path), join(copy, path));
  }

  run(`node scripts/init.ts ${name} --db ${values.db} --yes`);
  await moveToFreePorts();
  run("git init --quiet && pnpm install --frozen-lockfile");

  const lockfile = readFileSync(join(copy, "pnpm-lock.yaml"), "utf8");

  run("pnpm install --lockfile-only --no-frozen-lockfile");

  if (readFileSync(join(copy, "pnpm-lock.yaml"), "utf8") !== lockfile) {
    throw new Error("pnpm writes another lockfile than scripts/init/lockfile.ts.");
  }

  if (values.db === "postgres") {
    startedContainers = true;
    run(`docker compose --project-name ${name} up -d --wait`);
  }

  run("pnpm exec vp run check");
  // With CI set, Playwright starts its own server and never uses one that is already there.
  run("cd apps/app && pnpm exec vp run e2e", { CI: "true" });
  console.log(`\nA new project with ${values.db} passes.`);
} finally {
  if (startedContainers) {
    run(`docker compose --project-name ${name} down --volumes`);
  }

  rmSync(copy, { recursive: true, force: true });
}
