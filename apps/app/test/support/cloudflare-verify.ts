import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer, Schema } from "effect";
import { afterEach, beforeEach } from "vite-plus/test";

import { verifyRelease } from "../../hosting/cloudflare/deploy-verify.ts";
import { createApp } from "../../src/server/app/app.ts";
import { DatabaseProbe } from "../../src/server/foundation/database-probe.ts";
import { memoryServices, testDependencies, testEnv } from "./server.ts";

export const SCRIPT = join(import.meta.dirname, "../../hosting/cloudflare/deploy-verify.ts");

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

interface Answer {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

interface File {
  readonly status?: number;
  readonly type?: string;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export const STYLES = "/site/site-a1b2.css";

const HEALTH = "/api/health/ready";

export const readyAs = (version: string): Answer => ({
  status: 200,
  body: JSON.stringify({ status: "ready", version }),
});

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
}

const filesOf = ({ page, styles }: Site) =>
  new Map([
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

export const agents = new Set<string | undefined>();

const HIDDEN = { cookie: "planted-cookie", header: "planted-header" };

// The certificate is for localhost. Without it, the site is plain http.
export const serve = async (
  release: Release,
  { certificate, ...site }: Site & { certificate?: { key: string; cert: string } } = {},
) => {
  const files = filesOf(site);
  const answer = await answerAs(release, HEALTH);

  const handle: RequestListener = ({ url = "", headers }, response) => {
    agents.add(headers["user-agent"]);

    const file = files.get(url);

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

    const { status, body } =
      headers["cache-control"] === "no-cache" ? answer : readyAs("from-a-cache");

    response.writeHead(url === HEALTH ? status : 404, { "content-type": "application/json" });
    response.end(body);
  };

  return certificate === undefined
    ? `http://127.0.0.1:${await listen(createServer(handle))}`
    : `https://localhost:${await listen(createTlsServer(certificate, handle))}`;
};

export const ORIGIN = "https://app.example";
export const STARTED = Date.UTC(2026, 0, 1);
export const REQUEST_MS = 500;

const MOST_PAUSES = 50;

// Each health check takes the next answer, and the last one stays. Only a request or a pause moves
// this clock.
export const scripted = (health: ReadonlyArray<Answer | Error>, site: Site = {}) => {
  const files = filesOf(site);
  const left = [...health];
  const requests: Array<{ address: string; init: RequestInit }> = [];
  const pauses: number[] = [];

  let time = STARTED;

  const answerTo = ({ pathname }: URL): Response => {
    const file = files.get(pathname);

    if (file !== undefined) {
      const { status, type, body, headers } = file;

      return new Response(body, { status, headers: { "content-type": type, ...headers } });
    }

    const answer = left.length > 1 ? left.shift() : left[0];

    if (pathname !== HEALTH || answer === undefined) {
      throw new Error(`No answer for ${pathname}`);
    }

    if (answer instanceof Error) {
      throw answer;
    }

    const { status, body, headers } = answer;

    return new Response(body, {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  };

  const io = {
    now: () => time,
    sleep: async (milliseconds: number) => {
      pauses.push(milliseconds);
      time += milliseconds;

      // A loop that never ends would also keep the time limit of the test from firing.
      if (pauses.length > MOST_PAUSES) {
        throw new Error("The check never gives up");
      }
    },
    fetch: async (address: URL, init: RequestInit) => {
      requests.push({ address: address.href, init });
      time += REQUEST_MS;

      return answerTo(address);
    },
  };

  return {
    requests,
    pauses,
    check: (limitSeconds = 300) => verifyRelease("new", ORIGIN, limitSeconds, io),
  };
};

// This clock stands still until the last of the requests, so each real one gets all the time that
// production gives it, and no second try follows.
export const checkOnce = async (origin: string, requests = 1) => {
  let time = STARTED;
  let left = requests;

  return verifyRelease("new", origin, 10, {
    now: () => time,
    sleep: () => Promise.reject(new Error("The check did not give up")),
    fetch: async (address, init) => {
      try {
        return await fetch(address, init);
      } finally {
        left -= 1;
        time += left === 0 ? 10_000 : 0;
      }
    },
  });
};

export const verify = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
  new Promise<{ code: number | string | null; stdout: string; stderr: string }>((resolve) => {
    const options = { cwd: folder, env: { ...process.env, ...env } };

    execFile(process.execPath, [SCRIPT, ...args], options, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : (error.code ?? null), stdout, stderr });
    });
  });

export const resultFile = () => join(folder, "deploy-verify.json");

export const savedText = () => readFileSync(resultFile(), "utf8");
