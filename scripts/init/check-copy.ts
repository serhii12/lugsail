import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { readFiles } from "./files.ts";

const ROOT = join(import.meta.dirname, "../..");

// As long as the script allows, so line breaks and Postgres name limits are tested too.
const NAME = "the-longest-name-that-this-script-allows";

// The name is spelled out, because the cleanup must never reach another project.
const COMPOSE = `docker compose --project-name ${NAME}`;

// Its own ports, so the template's containers and servers can stay up.
const PORTS = {
  postgres: { "15432": "15532", "16432": "16532", "4173": "4273" },
  d1: { "4173": "4373" },
};

const { values } = parseArgs({ options: { db: { type: "string" }, keep: { type: "boolean" } } });
const database = values.db === "d1" || values.db === "postgres" ? values.db : undefined;

if (database === undefined) {
  throw new Error("Usage: node scripts/init/check-copy.ts --db postgres|d1 [--keep]");
}

let startedContainers = false;

const copy = mkdtempSync(join(tmpdir(), `template-${database}-`));

const run = (command: string, env: NodeJS.ProcessEnv = {}): void => {
  console.log(`\n$ ${command}`);

  const { status } = spawnSync(command, {
    cwd: copy,
    env: { ...process.env, ...env },
    shell: true,
    stdio: "inherit",
  });

  if (status !== 0) {
    throw new Error(`In ${copy}, this failed: ${command}`);
  }
};

const useOwnPorts = (): void => {
  for (const [path, text] of readFiles(copy)) {
    let moved = text;

    for (const [from, to] of Object.entries(PORTS[database])) {
      moved = path === "pnpm-lock.yaml" ? moved : moved.replaceAll(from, to);
    }

    if (moved !== text) {
      writeFileSync(join(copy, path), moved);
    }
  }
};

try {
  for (const path of readFiles(ROOT).keys()) {
    cpSync(join(ROOT, path), join(copy, path));
  }

  run(`node scripts/init.ts ${NAME} --db ${database} --yes`);
  useOwnPorts();
  // In CI, pnpm would refuse a lockfile that still lists the removed package.
  run("git init --quiet && pnpm install --no-frozen-lockfile && pnpm exec vp run format");

  if (database === "postgres") {
    startedContainers = true;
    run(`${COMPOSE} up -d --wait`);
  }

  run("pnpm exec vp run check");
  // With CI set, Playwright starts its own server and never uses one that is already there.
  run("cd apps/app && pnpm exec vp run e2e", { CI: "true" });
  console.log(`\nA new project with ${database} passes.`);
} finally {
  if (values.keep !== true) {
    if (startedContainers) {
      run(`${COMPOSE} down --volumes`);
    }

    rmSync(copy, { recursive: true, force: true });
  }
}
