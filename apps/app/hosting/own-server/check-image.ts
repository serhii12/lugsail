// Builds the image and starts it as a deploy kit does: a superuser on an empty Postgres, and nothing
// set but DATABASE_URL and PORT. Then runs it as production does.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = join(import.meta.dirname, "../../../..");
const POSTGRES = "postgres:18.7";

// Every migration grants to this role.
const APP_ROLE = "lugsail_app";

const id = `image-check-${randomBytes(4).toString("hex")}`;
const [image, database, app] = [`${id}:test`, `${id}-db`, `${id}-app`];
const commit = randomBytes(20).toString("hex");
const password = randomBytes(12).toString("hex");

// As Kamal runs it: see config/deploy.yml and .kamal/hooks/pre-deploy.
const LOCKED = ["--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges:true"];

// All files, unpacked: about 184 MiB of Node and Alpine, and 3 MiB of the app.
const MAX_IMAGE_KIB = 205 * 1024;

// The build leaves these in /app, and nothing else.
const APP_FILES = ["client", "main.js", "migrations"];

// Names of source, tests and notes. The npm of the base image has none, except its node_modules.
const SOURCE_NAMES = ["*.ts", "*.tsx", "*.test.*", "*.spec.*", ".git", ".scratch"];

// Room for a slow pull. Without a limit, a command or a request that hangs holds the check for ever.
const DOCKER_MS = 300_000;
const BUILD_MS = 1_200_000;
const ANSWER_MS = 5000;

const docker = (...args: ReadonlyArray<string>): string =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: DOCKER_MS,
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

const get = (url: string): Promise<Response> =>
  fetch(url, { signal: AbortSignal.timeout(ANSWER_MS) });

const psql = (name: string, sql: string): string =>
  docker(
    "exec",
    database,
    "psql",
    "-U",
    "postgres",
    "-d",
    name,
    "-v",
    "ON_ERROR_STOP=1",
    "-tAc",
    sql,
  );

const urlOf = (role: string, name: string): string =>
  `postgres://${role}:${password}@localhost:5432/${name}?sslmode=disable`;

const check = (what: string, isRight: boolean): void => {
  if (!isRight) {
    throw new Error(`Failed: ${what}`);
  }

  console.log(`ok  ${what}`);
};

const waitFor = async (
  what: string,
  container: string,
  isReady: () => Promise<boolean>,
  deadline = Date.now() + 60_000,
): Promise<void> => {
  if (await isReady().catch(() => false)) {
    console.log(`ok  ${what}`);
  } else if (Date.now() > deadline) {
    throw new Error(`Failed: ${what}\n${docker("logs", container)}`);
  } else {
    await sleep(500);
    await waitFor(what, container, isReady, deadline);
  }
};

// In the network of the database, so `localhost` leads there, and no port of this machine is taken.
const start = (options: ReadonlyArray<string>, url: string, ...command: ReadonlyArray<string>) =>
  docker(
    "run",
    ...options,
    `--network=container:${database}`,
    "-e",
    `DATABASE_URL=${url}`,
    "-e",
    "PORT=3000",
    image,
    ...command,
  );

const inImage = (command: string, ...args: ReadonlyArray<string>): string =>
  docker("run", "--rm", "--user=0", `--entrypoint=${command}`, image, ...args);

const checkFiles = (): void => {
  const files = inImage("ls", "-A", "/app").split("\n");

  check(
    `has only the built app in /app: ${files.join(", ")}`,
    files.toSorted().join() === APP_FILES.join(),
  );

  const names = ["node_modules", ...SOURCE_NAMES].flatMap((name) => ["-o", "-name", name]).slice(1);
  const npm = ["-path", "/usr/local/lib/node_modules", "-prune", "-o"];
  const source = inImage("find", "/", "-xdev", ...npm, "(", ...names, ")", "-print", "-prune");

  check(`has no source, tests or packages ${source.split("\n").slice(0, 5).join(" ")}`, !source);

  const size = Number.parseInt(inImage("du", "-skx", "/"), 10);

  check(`is not too big: ${size} KiB of at most ${MAX_IMAGE_KIB}`, size <= MAX_IMAGE_KIB);
};

const run = async (): Promise<void> => {
  execFileSync("docker", ["build", "--build-arg", `GIT_SHA=${commit}`, "--tag", image, ROOT], {
    stdio: "inherit",
    timeout: BUILD_MS,
  });

  const history = docker("history", "--no-trunc", "--format", "{{.CreatedBy}}", image);

  check(
    "runs as the user 1000",
    docker("inspect", "--format={{.Config.User}}", image) === "1000:1000",
  );
  check("has no secret in its history", !/postgres:\/\/|npmrc|SECRET|PASSWORD/iu.test(history));
  checkFiles();

  docker(
    "run",
    "--detach",
    `--name=${database}`,
    "--publish=127.0.0.1::3000",
    `--env=POSTGRES_PASSWORD=${password}`,
    POSTGRES,
  );

  const address = `http://${docker("port", database, "3000/tcp").split("\n")[0] ?? ""}`;

  const isUp = async (): Promise<boolean> => {
    const [up, version] = await Promise.all([get(`${address}/up`), get(`${address}/version.json`)]);

    return up.ok && JSON.stringify(await version.json()) === JSON.stringify({ sha: commit });
  };

  // Over TCP: the server that runs the first setup listens on a socket only.
  await waitFor("Postgres answers", database, async () => {
    docker("exec", database, "pg_isready", "--quiet", "--host=127.0.0.1");

    return true;
  });

  start(["--detach", `--name=${app}`], urlOf("postgres", "postgres"));
  await waitFor("starts on an empty Postgres, is ready and names its commit", app, isUp);
  check("sends a page", (await get(address)).ok);

  docker("rm", "--force", app);
  psql("postgres", "CREATE DATABASE production");

  const migrate = () => start(["--rm", ...LOCKED], urlOf("postgres", "production"), "migrate");

  check("applies the migrations with one command", migrate().startsWith("Applied 0001_"));
  check("finds none the second time", migrate() === "No new migrations.");

  psql("postgres", `ALTER ROLE ${APP_ROLE} PASSWORD '${password}'`);
  start(["--detach", `--name=${app}`, ...LOCKED], urlOf(APP_ROLE, "production"));
  await waitFor("is ready as the app role, with a file system that it cannot write", app, isUp);
  docker("stop", "--time=30", app);
  check("ends well when it is stopped", docker("wait", app) === "0");
};

try {
  await run();
  console.log("The image passes.");
} finally {
  for (const container of [app, database]) {
    execFileSync("docker", ["rm", "--force", "--volumes", container], {
      stdio: "ignore",
      timeout: DOCKER_MS,
    });
  }

  execFileSync("docker", ["image", "rm", "--force", image], {
    stdio: "ignore",
    timeout: DOCKER_MS,
  });
}
