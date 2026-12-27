import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Predicate } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { type Ended, type Io, runCli } from "../../scripts/cli.ts";
import { createApp } from "../../src/server/app/app.ts";
import { APP_ORIGIN, signToken, testDependencies, testEnv } from "../support/server.ts";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const app = createApp(testDependencies());
const run = promisify(execFile);

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
}

// A fetch that sends each call to the app, and keeps a record of every request it sends.
const sending =
  (sent: Sent[]): Io["fetch"] =>
  async (url, init = {}) => {
    const headers = new Headers(init.headers);

    sent.push({ method: init.method ?? "GET", path: url.pathname, headers });

    return app.request(`${url.pathname}${url.search}`, { ...init, headers }, testEnv());
  };

const ioFor = async (
  args: ReadonlyArray<string>,
  options: {
    readonly stdin?: string;
    readonly env?: Partial<Io["env"]>;
    readonly fetch?: Io["fetch"];
    readonly sent?: Sent[];
  } = {},
): Promise<Io> => ({
  args,
  env: {
    API_ORIGIN: APP_ORIGIN,
    API_TOKEN: undefined,
    API_IDEMPOTENCY_KEY: undefined,
    ...options.env,
  },
  stdin: async () => options.stdin ?? "",
  fetch: options.fetch ?? sending(options.sent ?? []),
});

const codeOf = (ended: Ended) => JSON.parse(ended.stderr).code;

const writesOf = (sent: ReadonlyArray<Sent>) => sent.filter(({ method }) => method !== "GET");

describe("the command line", () => {
  it("lists the actions and describes one, with no account", async () => {
    const listed = await runCli(await ioFor(["list"]));

    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain("rename_tenant:");
    expect(listed.stdout).toContain("PATCH /api/v1/tenants/{tenantId}");

    const described = await runCli(await ioFor(["describe", "rename_tenant"]));

    expect(described.exitCode).toBe(0);
    expect(described.stdout).toContain("path tenantId (required)");
    expect(described.stdout).toContain("body version");
    expect(described.stdout).toContain("409 version-conflict:");
  });

  it("calls a read with the token, and prints the JSON only", async () => {
    const token = await signToken("ana");

    const ended = await runCli(
      await ioFor(["call", "list_tenants"], { env: { API_TOKEN: token } }),
    );

    expect(ended.exitCode).toBe(0);
    expect(JSON.parse(ended.stdout)).toEqual(expect.any(Object));
    expect(ended.stdout).not.toContain(token);
    expect(ended.stderr).toBe("");
  });

  it("ends with 1 when the server refuses, and keeps the problem", async () => {
    const ended = await runCli(await ioFor(["call", "list_tenants"]));

    expect(ended.exitCode).toBe(1);
    expect(codeOf(ended)).toBe("unauthenticated");
  });

  it("sends nothing for a write with no key, and ends with 2", async () => {
    const sent: Sent[] = [];
    const token = await signToken("ana");

    const ended = await runCli(
      await ioFor(["call", "create_tenant"], {
        stdin: '{"name":"Team"}',
        env: { API_TOKEN: token },
        sent,
      }),
    );

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("key-required");
    expect(writesOf(sent)).toEqual([]);
  });

  it("sends the key from the env, and gets the same answer on a retry", async () => {
    const env = { API_TOKEN: await signToken("ana"), API_IDEMPOTENCY_KEY: crypto.randomUUID() };

    const first = await runCli(
      await ioFor(["call", "create_tenant", "--key"], { stdin: '{"name":"Team"}', env }),
    );

    const again = await runCli(
      await ioFor(["call", "create_tenant", "--key"], { stdin: '{"name":"Team"}', env }),
    );

    expect(first.exitCode).toBe(0);
    expect(again.stdout).toBe(first.stdout);
  });

  it("ends with 2 for a key flag with no key in the env", async () => {
    const ended = await runCli(
      await ioFor(["call", "create_tenant", "--key"], {
        stdin: '{"name":"Team"}',
        env: { API_TOKEN: await signToken("ana") },
      }),
    );

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("no-key");
  });

  it("refuses a field that the action does not take, and sends nothing", async () => {
    const sent: Sent[] = [];

    const ended = await runCli(
      await ioFor(["call", "rename_tenant", "--key"], {
        stdin: '{"nope":1}',
        env: { API_TOKEN: await signToken("ana"), API_IDEMPOTENCY_KEY: crypto.randomUUID() },
        sent,
      }),
    );

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("unknown-field");
    expect(writesOf(sent)).toEqual([]);
  });

  it("ends with 2 for input that is not one JSON object", async () => {
    const ended = await runCli(await ioFor(["call", "list_tenants"], { stdin: "[1]" }));

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("malformed-input");
  });

  it("does not follow a redirect, and ends with 2", async () => {
    const sent: Sent[] = [];

    const redirecting: Io["fetch"] = async (url, init) => {
      if (url.pathname === "/api/openapi.json") {
        return app.request("/api/openapi.json", {}, testEnv());
      }

      sent.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        headers: new Headers(init?.headers),
      });

      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.test/" },
      });
    };

    const ended = await runCli(
      await ioFor(["call", "list_tenants"], {
        fetch: redirecting,
        env: { API_TOKEN: await signToken("ana") },
      }),
    );

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("redirect-refused");
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["a path", "https://api.example.test/path"],
    ["plain http to a name", "http://api.example.test"],
    ["a user name", "https://ana@api.example.test"],
  ])("refuses an origin with %s, and sends nothing", async (_case, origin) => {
    const sent: Sent[] = [];
    const ended = await runCli(await ioFor(["list"], { env: { API_ORIGIN: origin }, sent }));

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("origin-refused");
    expect(sent).toEqual([]);
  });

  it("refuses an unknown action with 2", async () => {
    const ended = await runCli(await ioFor(["call", "make_it_so"]));

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("unknown-action");
  });

  it("runs as a file, over loopback, with the same answer", async () => {
    const server = createServer((request, response) => {
      void answer(request, response);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
      const address = server.address();
      const port = Predicate.isObject(address) ? address.port : 0;

      const { stdout } = await run(
        process.execPath,
        [join(REPO, "apps/app/scripts/cli.ts"), "list"],
        { env: { ...process.env, API_ORIGIN: `http://127.0.0.1:${String(port)}` } },
      );

      expect(stdout).toContain("list_tenants:");
    } finally {
      server.close();
    }
  });
});

// The app behind a plain Node server, so that the command runs over a real socket.
const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
  const chunks: Buffer[] = [];
  const headers = new Headers();

  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }

  for (const [name, value] of Object.entries(request.headers)) {
    headers.set(name, [value].flat().join(", "));
  }

  const reply = await app.request(
    request.url ?? "/",
    {
      method: request.method ?? "GET",
      headers,
      body: chunks.length === 0 ? null : Buffer.concat(chunks),
    },
    testEnv(),
  );

  response.writeHead(reply.status, Object.fromEntries(reply.headers));
  response.end(Buffer.from(await reply.arrayBuffer()));
};
