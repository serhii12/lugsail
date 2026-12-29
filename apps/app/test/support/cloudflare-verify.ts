import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer, Schema } from "effect";
import { afterEach, beforeEach, expect } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { DatabaseProbe } from "../../src/server/foundation/database-probe.ts";
import { memoryServices, testDependencies, testEnv } from "./server.ts";

const SCRIPT = join(import.meta.dirname, "../../hosting/cloudflare/deploy-verify.ts");

let stop: (() => void) | undefined;

let folder: string;

export const stopServer = () => stop?.();

export const setUpVerify = (): void => {
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "deploy-verify-"));
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    rmSync(folder, { recursive: true, force: true });
  });
};

type State = "ready" | "unsafe-role" | "schema-behind";

export interface Release {
  readonly version: string;
  readonly state?: State;
  readonly secret?: string;
}

type Answer =
  | Release
  | { status: number; body: string; headers?: Readonly<Record<string, string>> };

interface File {
  readonly status?: number;
  readonly type?: string;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export const STYLES = "/site/site-a1b2.css";

const PAGE = `<!doctype html><html><head><link rel="canonical" href="https://app.example/"/><link rel="icon" href="data:,"/><link rel="stylesheet" href="${STYLES}"/></head></html>`;

const Port = Schema.Struct({ port: Schema.Number });

export const answerAs = async (
  { version, state = "ready", secret = "set" }: Release,
  path: string,
) => {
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

export const listen = async (server: Listening): Promise<number> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  stop = () => server.close();

  return Schema.decodeUnknownSync(Port)(server.address()).port;
};

export interface Site {
  readonly page?: File;
  readonly styles?: File;
  // For localhost. Without it, the site is plain http.
  readonly certificate?: { readonly key: string; readonly cert: string };
}

export const agents = new Set<string | undefined>();

const HIDDEN = { cookie: "planted-cookie", header: "planted-header" };

export const serve = async (
  answers: ReadonlyArray<Answer>,
  { page, styles, certificate }: Site = {},
) => {
  let count = 0;

  const files = new Map([
    ["/", { status: 200, type: "text/html; charset=utf-8", body: PAGE, headers: {}, ...page }],
    [
      STYLES,
      {
        status: 200,
        type: "text/css; charset=utf-8",
        body: "a{color:red}",
        headers: {},
        ...styles,
      },
    ],
  ]);

  const handle: RequestListener = (request, response) => {
    agents.add(request.headers["user-agent"]);

    const file = files.get(request.url ?? "");

    if (file !== undefined) {
      response.writeHead(file.status, {
        "content-type": file.type,
        "set-cookie": `session=${HIDDEN.cookie}`,
        "x-planted": HIDDEN.header,
        ...file.headers,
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

      response.writeHead(status, {
        "content-type": "application/json",
        ...("headers" in answer ? answer.headers : undefined),
      });
      response.end(body);
    };

    count += 1;
    void reply();
  };

  return certificate === undefined
    ? `http://127.0.0.1:${await listen(createServer(handle))}`
    : `https://localhost:${await listen(createTlsServer(certificate, handle))}`;
};

export const verify = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
  new Promise<{ code: number | string | null; output: string }>((resolve) => {
    const options = { cwd: folder, env: { ...process.env, ...env } };

    execFile(process.execPath, [SCRIPT, ...args], options, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : (error.code ?? null), output: stdout + stderr });
    });
  });

export const resultFile = () => join(folder, "deploy-verify.json");

export const savedText = () => readFileSync(resultFile(), "utf8");

export const failure = async (origin: string): Promise<string> => {
  const { code, output } = await verify(["new", "--origin", origin, "--limit", "1"]);

  expect(code).toBe(1);

  return output;
};
