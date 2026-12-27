import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { Agent, request as startRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { dropDatabase } from "../../database/postgres/local-databases.ts";
import { ownerUrl } from "../../database/postgres/local.ts";
import { limitsFor } from "../../hosting/limits.ts";
import { startCollector } from "../support/own-server-collector.ts";
import { createPostgres } from "../support/postgres.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const APP_DIR = join(import.meta.dirname, "../..");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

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

const start = (command: string, env: Readonly<Record<string, string>>) => {
  const child = spawn(process.execPath, [program, command], {
    env: { PATH: process.env["PATH"], GIT_SHA: COMMIT, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";

  running = child;
  child.stdout.on("data", (chunk) => (output += String(chunk)));
  child.stderr.on("data", (chunk) => (output += String(chunk)));

  return {
    child,
    output: () => output,
    ended: new Promise<number | null>((resolve) => child.once("exit", resolve)),
  };
};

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

describe("the dev server", () => {
  it("runs the server beside the pages", async () => {
    let output = "";

    const child = spawn(
      join(APP_DIR, "node_modules/.bin/vp"),
      ["dev", "--mode", "dev", "--host", "127.0.0.1", "--port", "0"],
      { cwd: copy, env: { ...process.env, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "ignore"] },
    );

    running = child;
    child.stdout.on("data", (chunk) => (output += String(chunk)));

    const origin = await vi.waitFor(
      () => {
        const found = /http:\/\/127\.0\.0\.1:\d+/u.exec(output)?.[0];

        expect(found).toBeDefined();

        return found ?? "";
      },
      { timeout: 20_000 },
    );

    const [version, page] = await Promise.all([fetch(`${origin}/version.json`), fetch(origin)]);

    expect(await version.json()).toEqual({ sha: "unknown" });
    expect(page.status).toBe(200);
  });
});

describe("the program of the own server", () => {
  it("answers a deploy kit, the API, the files and the pages", async () => {
    const { ask } = await serve();

    const [up, version, api, page, missing] = await Promise.all(
      ["/up", "/version.json", "/api/health/live", "/es/", "/nothing"].map(ask),
    );

    expect([up?.status, api?.status, page?.status, missing?.status]).toEqual([200, 200, 200, 404]);
    expect(await version?.json()).toEqual({ sha: COMMIT });
    // Longer than a proxy waits before it uses a connection again.
    expect(up?.headers.get("keep-alive")).toBe("timeout=65");
    expect(await page?.text()).toContain('lang="es"');
  });

  it("keeps a hashed file in the browser for a year, however its address is written", async () => {
    const { ask } = await serve();
    const script = /src="(\/assets\/[^"]+)"/u.exec(await (await ask("/signin")).text())?.[1] ?? "";
    const coded = script.replace("/a", "/%61");
    const answers = await Promise.all([script, coded, "/assets/none.js"].map(ask));

    expect(answers.map(({ status, headers }) => [status, headers.get("cache-control")])).toEqual([
      [200, "public, max-age=31536000, immutable"],
      [200, "public, max-age=31536000, immutable"],
      [404, "no-store"],
    ]);
  });

  it("limits each visitor by the address that the proxies saw", async () => {
    const { port } = await serve();

    const agent = new Agent({ keepAlive: true, maxSockets: 8 });

    const call = (visitor: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const forwarded = `${crypto.randomUUID()}, ${visitor}, 198.51.100.1`;

        const request = startRequest(
          {
            agent,
            port,
            host: "127.0.0.1",
            path: "/api/public/none",
            headers: { "x-forwarded-for": forwarded },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        );

        request.once("error", reject);
        request.end();
      });

    const { limit } = limitsFor("production").API_LIMITER;
    const answers = await Promise.all(Array.from({ length: limit + 1 }, () => call("203.0.113.7")));

    expect(answers.filter((status) => status === 429)).toHaveLength(1);
    expect(await call("203.0.113.8")).toBe(404);
    agent.destroy();
  });

  it("keeps running when the database is away, and is not ready", async () => {
    const { ask } = await serve("postgres://app:Sesame@127.0.0.1:1/none");
    const [up, page] = await Promise.all([ask("/up"), ask("/")]);

    expect([up.status, page.status]).toEqual([503, 200]);
  });

  it("finishes the request that it has when it is stopped, and then ends well", async () => {
    const { child, ended, port, output } = await serve();

    const request = startRequest({
      port,
      host: "127.0.0.1",
      path: "/api/events/named",
      method: "POST",
      headers: { "content-type": "application/json", expect: "100-continue" },
    });

    const status = new Promise<number | undefined>((resolve, reject) => {
      request.once("error", reject);
      request.once("response", (response) => {
        response.resume();
        resolve(response.statusCode);
      });
    });

    // The server has the request once it asks for the rest of it.
    const asked = new Promise((resolve) => {
      request.once("continue", () => resolve("asked"));
    });

    request.flushHeaders();
    // `status` fails when there is no connection, so this does not wait for nothing.
    expect(await Promise.race([asked, status])).toBe("asked");

    child.kill("SIGTERM");
    await vi.waitFor(
      () => expect(fetch(`http://127.0.0.1:${port}/up`)).rejects.toThrow("fetch failed"),
      {
        timeout: 10_000,
      },
    );
    request.end('{"name":"page_viewed","page":"/"}');

    expect(await status).toBe(204);
    expect([await ended, output().includes('"level":"error"')]).toEqual([0, false]);
  });

  it("sends traces to the collector that its environment names", async () => {
    const collector = await startCollector();

    const { child, ended, ask } = await serve(database.app, {
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
    });

    await ask("/api/health/ready");
    child.kill("SIGTERM");
    await ended;
    collector.stop();

    expect(collector.spans().map(({ name }) => name)).toContain("GET");
  });

  it("applies migrations with one command, and a second run finds none", async () => {
    const empty = `lugsail_test_${crypto.randomUUID().replaceAll("-", "")}`;

    await withConnection(ownerUrl("postgres"), (sql) => sql`CREATE DATABASE ${sql(empty)}`);

    const first = start("migrate", { DATABASE_URL: ownerUrl(empty) });
    const firstEnd = await first.ended;
    const second = start("migrate", { DATABASE_URL: ownerUrl(empty) });
    const secondEnd = await second.ended;

    await dropDatabase(empty);
    expect([firstEnd, secondEnd]).toEqual([0, 0]);
    expect(first.output()).toContain("Applied 0001_init.sql");
    expect(second.output()).toBe("No new migrations.\n");
  });

  it("says what is wrong and nothing of an address, when it cannot start or migrate", async () => {
    const none = start("serve", {});

    expect(await none.ended).toBe(1);
    expect(none.output()).toContain("DATABASE_URL has no value");

    const wrong = start("migrate", { DATABASE_URL: "postgres://owner:Sesame@kite.invalid/app" });

    expect(await wrong.ended).toBe(1);
    expect(wrong.output()).toContain("Cannot connect to Postgres");
    expect(wrong.output()).not.toMatch(/Sesame|kite/u);
  });

  it("has no code of the fake identity provider", () => {
    const code = readFileSync(program, "utf8");

    expect(["/__e2e/idp", "fake-idp-key", "idp.e2e"].filter((mark) => code.includes(mark))).toEqual(
      [],
    );
  });
});
