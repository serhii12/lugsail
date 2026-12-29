import { execFileSync, execSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const TEMPLATE = join(import.meta.dirname, "../..");

const { on, db, only, shard } = parseArgs({
  options: {
    on: { type: "string", default: "cloudflare" },
    db: { type: "string", default: "postgres" },
    only: { type: "string", default: "all" },
    shard: { type: "string" },
  },
}).values;

if (only !== "all" && only !== "check" && only !== "e2e") {
  throw new Error(`Unknown --only value "${only}". Use all, check or e2e.`);
}

if (shard !== undefined && shard !== "" && !/^\d+\/\d+$/u.test(shard)) {
  throw new Error(`Invalid --shard value "${shard}". Use index/total, such as 1/2.`);
}

// New for each run, so the cleanup reaches nothing else, and as long as the script allows.
const name = `copy-${randomBytes(8).toString("hex")}-with-a-long-name-x`;
const outer = mkdtempSync(join(tmpdir(), "template-check-"));
const project = join(outer, name);

// Any real v4 UUID, because `cf` refuses other text. It names a local database only.
const LOCAL_D1 = "11111111-1111-4111-8111-111111111111";

const compose = `docker compose --project-name ${name}`;

const run = (command: string, cwd = project): void => {
  console.log(`\n$ ${command}`);
  execSync(command, { cwd, stdio: ["ignore", "inherit", "inherit"] });
};

// No shell may read the path in the command.
const runWith = (command: string, args: ReadonlyArray<string>, cwd: string): void => {
  console.log(`\n$ ${[command, ...args].join(" ")}`);
  execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
};

const runChecks = (): void => {
  if (shard === undefined || shard === "") {
    run("pnpm exec vp run check");

    return;
  }

  const [index, total] = shard.split("/");
  let staticFailed = false;

  // The last shard, because alphabetical sharding puts more slow tests early.
  if (index === total) {
    try {
      run("pnpm exec vp run --log grouped check:static-all");
    } catch {
      staticFailed = true;
    }
  } else if (on === "cloudflare") {
    run("pnpm exec vp run -r types");
  }

  run(`cd apps/app && pnpm exec vp test run --shard=${shard}`);

  if (staticFailed) {
    throw new Error("Static checks failed.");
  }
};

try {
  // The template itself runs each minute. Only this copy runs the hourly schedule that Neon gets.
  const host = on === "cloudflare" && db === "postgres" ? ["--host", "neon"] : [];

  runWith(
    "node",
    ["scripts/init.ts", name, "--on", on, "--db", db, ...host, "--to", project, "--yes"],
    TEMPLATE,
  );

  // The template's own containers and servers can stay up.
  const port = randomInt(20_000, 30_000);

  for (const path of globSync("{compose.yaml,apps/app/**/*.ts}", { cwd: project })) {
    const text = readFileSync(join(project, path), "utf8")
      .replaceAll("15432", String(port))
      .replaceAll("16432", String(port + 1))
      .replaceAll("4173", String(port + 2));

    writeFileSync(join(project, path), text);
  }

  run("pnpm install --frozen-lockfile && git add pnpm-lock.yaml");
  // pnpm must write the same lockfile as scripts/init/lockfile.ts.
  run("pnpm install --lockfile-only --no-frozen-lockfile && git diff --exit-code pnpm-lock.yaml");

  if (db === "postgres") {
    run(`${compose} up -d --wait`);
  }

  if (db === "d1" && only !== "e2e") {
    const local = ["--local", "--persist-to", join(outer, "d1")];
    const apply = ["d1", "migrations", "apply", LOCAL_D1, ...local, "--dir", "migrations/d1"];

    // The tests apply the files with code of our own. A deploy uses this command.
    runWith("pnpm", ["exec", "vp", "exec", "cf", ...apply], join(project, "apps/app"));

    // Loaded here, because only a D1 run has the packages of these files.
    const { missingMigrations } =
      await import("../../apps/app/database/d1/cloudflare/deploy-checks.ts");

    const { migrationFiles } = await import("../../apps/app/database/d1/migrations.ts");

    const missing = await missingMigrations(
      LOCAL_D1,
      migrationFiles().map(({ name: file }) => file),
      local,
    );

    if (missing.length > 0) {
      throw new Error(`cf did not apply these migrations: ${missing.join(", ")}.`);
    }
  }

  if (only !== "e2e") {
    runChecks();
  }

  if (only !== "check") {
    // With CI set, Playwright starts its own server and never uses one that is already there.
    run("cd apps/app && CI=true pnpm exec vp run e2e");

    if (on === "own-server") {
      run("node apps/app/hosting/own-server/check-image.ts");
    }
  }

  console.log(`\nA new project on ${on} with ${db} passes.`);
} finally {
  if (globSync("compose.yaml", { cwd: project }).length > 0) {
    run(`${compose} down --volumes`);
  }

  rmSync(outer, { recursive: true, force: true });
}
