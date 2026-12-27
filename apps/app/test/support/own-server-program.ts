import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, expect, vi } from "vite-plus/test";

import { createPostgres } from "./postgres.ts";

export const APP_DIR = join(import.meta.dirname, "../..");
export const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const FILES = [
  "src",
  "database",
  "hosting",
  "messages",
  "migrations",
  "scripts",
  "app-shell.html",
  "package.json",
  "tsconfig.json",
  "tsr.config.json",
  "vite.config.ts",
  "settings.ts",
];

// The real build of the production mode, in a folder of its own, and a database. It ends each program
// after its test.
export const builtProgram = () => {
  let copy: string;
  let image: string;
  let program: string;
  let database: Awaited<ReturnType<typeof createPostgres>>;

  // A copy, so a build here does not replace the output that another task reads.
  beforeAll(async () => {
    database = await createPostgres();
    copy = mkdtempSync(join(tmpdir(), "own-server-"));

    for (const file of FILES) {
      cpSync(join(APP_DIR, file), join(copy, file), { recursive: true });
    }

    const manifest = readFileSync(join(copy, "package.json"), "utf8");

    writeFileSync(
      join(copy, "package.json"),
      manifest.replace(/("#hosting\/\*": )".*"/u, '$1"./hosting/own-server/*.ts"'),
    );
    symlinkSync(join(APP_DIR, "node_modules"), join(copy, "node_modules"));

    const { status, stdout, stderr } = spawnSync(
      join(APP_DIR, "node_modules/.bin/vp"),
      ["build", "--mode", "production"],
      { cwd: copy, encoding: "utf8" },
    );

    if (status !== 0) {
      throw new Error(stdout + stderr);
    }

    // Away from every node_modules, as in the image.
    image = mkdtempSync(join(tmpdir(), "own-server-image-"));
    cpSync(join(copy, "dist/app"), image, { recursive: true });
    program = join(image, "main.js");
  });

  let running: ChildProcess | undefined;

  afterEach(() => {
    running?.kill("SIGKILL");
    running = undefined;
  });

  afterAll(async () => {
    rmSync(copy, { recursive: true, force: true });
    rmSync(image, { recursive: true, force: true });
    await database.dispose();
  });

  // `typed` is all that comes on stdin.
  const startWith = (
    typed: string,
    command: string,
    env: Readonly<Record<string, string>>,
    ...flags: ReadonlyArray<string>
  ) => {
    const child = spawn(process.execPath, [program, command, ...flags], {
      env: { PATH: process.env["PATH"], GIT_SHA: COMMIT, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stdin.end(typed);

    let output = "";
    let stdout = "";

    running = child;
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => (output += String(chunk)));

    return {
      child,
      output: () => output,
      stdout: () => stdout,
      ended: new Promise<number | null>((resolve) => child.once("close", resolve)),
    };
  };

  const start = (
    command: string,
    env: Readonly<Record<string, string>>,
    ...flags: ReadonlyArray<string>
  ) => startWith("", command, env, ...flags);

  const serve = async (url = database.app, env: Readonly<Record<string, string>> = {}) => {
    const server = start("serve", { DATABASE_URL: url, PORT: "0", ...env });

    const port = await vi.waitFor(
      () => {
        const found = /"port":(\d+)/u.exec(server.output())?.[1];

        expect(found).toBeDefined();

        return Number(found);
      },
      { timeout: 10_000 },
    );

    return { ...server, port, ask: (path: string) => fetch(`http://127.0.0.1:${port}${path}`) };
  };

  return {
    start,
    startWith,
    serve,
    // The program ends with the test, however the test ends.
    keep: (child: ChildProcess) => {
      running = child;
    },
    copy: () => copy,
    code: () => readFileSync(program, "utf8"),
    database: () => database,
  };
};
