import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { DatabaseProbe } from "../../src/server/foundation/database-probe.ts";
import { createCertificate } from "../support/certificate.ts";
import { memoryServices, testDependencies, testEnv } from "../support/server.ts";

const SCRIPT = join(import.meta.dirname, "../../hosting/cloudflare/deploy-verify.ts");

let stop: (() => void) | undefined;

// Where the script runs, and leaves its file.
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "deploy-verify-"));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  rmSync(folder, { recursive: true, force: true });
});

type State = "ready" | "unsafe-role" | "schema-behind";

interface Release {
  readonly version: string;
  readonly state?: State;
  readonly secret?: string;
}

type Answer = Release | { status: number; body: string };

interface File {
  readonly status?: number;
  readonly type?: string;
  readonly body?: string;
}

const STYLES = "/site/site-a1b2.css";

// As the build writes it.
const PAGE = `<!doctype html><html><head><link rel="canonical" href="https://app.example/"/><link rel="icon" href="data:,"/><link rel="stylesheet" href="${STYLES}"/></head></html>`;

const Port = Schema.Struct({ port: Schema.Number });

const answerAs = async ({ version, state = "ready", secret = "set" }: Release, path: string) => {
  const app = createApp({
    ...testDependencies(),
    services: (env) =>
      Layer.merge(
        memoryServices()(env),
        Layer.succeed(DatabaseProbe)({ check: Effect.succeed(state) }),
      ),
  });

  const VERSION = { ...testEnv().VERSION, tag: version };

  const response = await app.request(
    path,
    {},
    { ...testEnv(), VERSION, AUTH_CLIENT_SECRET: secret },
  );

  return {
    status: response.status,
    body: await response.text(),
    cacheControl: response.headers.get("cache-control"),
  };
};

interface Listening {
  readonly listen: (port: number, host: string, ready: () => void) => object;
  readonly address: () => object | string | null;
  readonly close: () => object;
}

const listen = async (server: Listening): Promise<number> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  stop = () => server.close();

  return Schema.decodeUnknownSync(Port)(server.address()).port;
};

interface Site {
  readonly page?: File;
  readonly styles?: File;
}

const HIDDEN = { cookie: "planted-cookie", header: "planted-header" };

// The real app over HTTP, with the two files that the host serves itself. Each request for the state takes
// the next answer, and the last one repeats. A request that a cache may answer gets the version from
// before the deploy.
const serve = async (answers: ReadonlyArray<Answer>, { page, styles }: Site = {}) => {
  let count = 0;

  const files = new Map([
    ["/", { status: 200, type: "text/html; charset=utf-8", body: PAGE, ...page }],
    [STYLES, { status: 200, type: "text/css; charset=utf-8", body: "a{color:red}", ...styles }],
  ]);

  const server = createServer((request, response) => {
    const file = files.get(request.url ?? "");

    if (file !== undefined) {
      response.writeHead(file.status, {
        "content-type": file.type,
        "set-cookie": `session=${HIDDEN.cookie}`,
        "x-planted": HIDDEN.header,
      });
      response.end(file.body);

      return;
    }

    const answer = answers[Math.min(count, answers.length - 1)]!;

    const reply = async () => {
      const cached = request.headers["cache-control"] !== "no-cache";

      const { status, body } =
        "body" in answer
          ? answer
          : await answerAs(cached ? { ...answer, version: "cached" } : answer, request.url ?? "/");

      response.writeHead(status, { "content-type": "application/json" });
      response.end(body);
    };

    count += 1;
    void reply();
  });

  return `http://127.0.0.1:${await listen(server)}`;
};

const verify = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
  new Promise<{ code: number | string | null; output: string }>((resolve) => {
    const options = { cwd: folder, env: { ...process.env, ...env } };

    execFile(process.execPath, [SCRIPT, ...args], options, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : (error.code ?? null), output: stdout + stderr });
    });
  });

const resultFile = () => join(folder, "deploy-verify.json");

const savedText = () => readFileSync(resultFile(), "utf8");

const failure = async (origin: string): Promise<string> => {
  const { code, output } = await verify(["new", "--origin", origin, "--limit", "1"]);

  expect(code).toBe(1);

  return output;
};

it("passes when the deployed version is ready", async () => {
  const origin = await serve([{ version: "new" }]);

  expect(await verify(["new", "--origin", origin])).toEqual({
    code: 0,
    output: `Version new is ready at ${origin}.\n`,
  });
});

it("asks an answer that no cache may keep", async () => {
  expect(await answerAs({ version: "new" }, "/api/health/ready")).toMatchObject({
    status: 200,
    cacheControl: "no-store",
  });
  expect(
    await answerAs({ version: "new", state: "unsafe-role" }, "/api/health/ready"),
  ).toMatchObject({
    status: 503,
    cacheControl: "no-store",
  });
});

it("waits for the new version while the old one still answers", async () => {
  const origin = await serve([
    { version: "old" },
    { version: "new", state: "unsafe-role" },
    { version: "new" },
  ]);

  expect((await verify(["new", "--origin", origin, "--limit", "20"])).code).toBe(0);
});

describe("the first page and its styles", () => {
  it.each<[string, Site, string]>([
    ["a page with an error", { page: { status: 500 } }, "/ gave HTTP 500"],
    ["a page that sends the visitor away", { page: { status: 302 } }, "/ gave HTTP 302"],
    ["a page that is no HTML", { page: { type: "text/plain" } }, '/ gave "text/plain"'],
    ["an empty page", { page: { body: " \n" } }, "/ is empty"],
    [
      "a page with no stylesheet",
      { page: { body: '<link rel="icon" href="/site/site-a1b2.css"/>' } },
      "/ links no stylesheet",
    ],
    [
      "a page with only a stylesheet of another site",
      { page: { body: '<link rel="stylesheet" href="https://app.invalid/a.css"/>' } },
      "/ links no stylesheet",
    ],
    ["a stylesheet that is gone", { styles: { status: 404 } }, `${STYLES} gave HTTP 404`],
    [
      "a stylesheet that is no CSS",
      { styles: { type: "text/html" } },
      `${STYLES} gave "text/html", not text/css`,
    ],
    ["an empty stylesheet", { styles: { body: "" } }, `${STYLES} is empty`],
  ])("fail with %s", async (_name, site, why) => {
    expect(await failure(await serve([{ version: "new" }], site))).toContain(`Last answer: ${why}`);
  });

  it.each([
    `<LINK HREF='${STYLES}' REL='preload Stylesheet'>`,
    `<link\n  href="site/site-a1b2.css"\n  rel="stylesheet">`,
  ])("find the stylesheet in %j", async (body) => {
    const origin = await serve([{ version: "new" }], { page: { body } });

    expect((await verify(["new", "--origin", origin])).code).toBe(0);
  });
});

describe("the saved file", () => {
  it("has each request with its status and time, and the verdict", async () => {
    const origin = await serve([{ version: "old" }, { version: "new" }]);

    await verify(["new", "--origin", origin, "--limit", "20"]);

    const good = { at: expect.any(String), milliseconds: expect.any(Number), problem: null };
    const state = { ...good, path: "/api/health/ready", contentType: "application/json" };

    expect(JSON.parse(savedText())).toEqual({
      version: "new",
      origin,
      verdict: "ready",
      lastProblem: null,
      asked: [
        { ...state, status: 200, problem: 'wrong version, "old" is running' },
        { ...state, status: 200 },
        { ...good, path: "/", status: 200, contentType: "text/html" },
        { ...good, path: STYLES, status: 200, contentType: "text/css" },
      ],
    });
  });

  it("is there after a failure too, also when no answer came", async () => {
    await failure("https://app.invalid");

    expect(JSON.parse(savedText())).toMatchObject({
      verdict: "not ready",
      lastProblem: "bad address (ENOTFOUND)",
      asked: [{ status: null, contentType: null, problem: "bad address (ENOTFOUND)" }],
    });
  });

  it("holds no secret of the environment, no cookie and no other header", async () => {
    const env = {
      CLOUDFLARE_API_TOKEN: "planted-token",
      AUTH_CLIENT_SECRET: "planted-auth-secret",
      RESEND_API_KEY: "planted-resend-key",
    };

    const origin = await serve([{ version: "new" }]);

    expect((await verify(["new", "--origin", origin], env)).code).toBe(0);
    expect(savedText()).toContain('"ready"');
    expect(savedText()).not.toContain("planted");
  });
});

describe("at the limit, it says what is wrong:", () => {
  it("another version", async () => {
    const origin = await serve([{ version: "old" }]);

    expect(await failure(origin)).toBe(
      `Version new was not ready at ${origin} within 1 seconds. Last answer: wrong version, "old" is running.\n`,
    );
  });

  it.each<[string, Release]>([
    ["with a database that is behind", { version: "new", state: "schema-behind" }],
    ["with a blank secret", { version: "new", secret: " " }],
  ])("an app %s", async (_name, release) => {
    expect(await failure(await serve([release]))).toContain("Last answer: HTTP 503.");
  });

  it.each([["a status that is not ready", '{"status":"not ready","version":"new"}']])(
    "%s, also with HTTP 200",
    async (_name, body) => {
      expect(await failure(await serve([{ status: 200, body }]))).toContain(
        "Last answer: HTTP 200, but not the answer of a ready app.",
      );
    },
  );

  it("an address that does not exist", async () => {
    expect(await failure("https://app.invalid")).toContain("Last answer: bad address (ENOTFOUND)");
  });

  it("a server that is down", async () => {
    const port = await listen(createSocketServer());

    stop?.();

    expect(await failure(`http://127.0.0.1:${port}`)).toContain(
      "Last answer: no connection (ECONNREFUSED)",
    );
  });

  it("a certificate that nobody trusts", async () => {
    const certificate = createCertificate("localhost");

    const port = await listen(
      createTlsServer(certificate, (_request, response) => response.end("{}")),
    );

    certificate.dispose();

    expect(await failure(`https://localhost:${port}`)).toContain("Last answer: bad certificate (");
  });

  it("a server that never answers", async () => {
    const port = await listen(createSocketServer());

    expect(await failure(`http://127.0.0.1:${port}`)).toContain("Last answer: too slow");
  });
});

it.each([
  [[]],
  [["new", "--limit", "Infinity"]],
  [["new", "--limit", "-1"]],
  [["new", "--origin", "app.example"]],
  [["new", "--origin", "ftp://app.example"]],
])("refuses the arguments %j", async (args) => {
  const { code, output } = await verify(args);

  expect(code).toBe(1);
  expect(output).toContain("Usage:");
  expect(existsSync(resultFile())).toBe(false);
});
