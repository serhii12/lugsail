import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Predicate } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { runCli } from "../../scripts/cli.ts";
import { app, codeOf, documentWith, ioFor, type Sent, writesOf } from "../support/cli.ts";
import { signToken, testEnv } from "../support/server.ts";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const run = promisify(execFile);

describe("the command line", () => {
  it("lists the actions as JSON, with no account", async () => {
    const listed = await runCli(await ioFor(["list"]));

    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout)).toContainEqual({
      name: "create_tenant",
      does: "Make a tenant, with the caller as its owner.",
      allowed: "signed-in",
      method: "POST",
      path: "/api/v1/tenants",
      once: true,
      confirm: false,
      price: null,
    });
  });

  it("describes all that a call needs and gives back, with each schema that it names", async () => {
    const tag = { $ref: "#/components/schemas/tag_item.input.Tag" };
    const tagged = { $ref: "#/components/schemas/tag_item.output.Tagged" };
    const key = { name: "idempotency-key", in: "header", required: false, schema: {} };
    const item = { name: "id", in: "path", required: true, schema: tag, "x-field": "item" };
    const body = { type: "object", properties: { size: { type: "integer" } }, required: ["size"] };

    const schemas = {
      "tag_item.input.Tag": { type: "string" },
      "tag_item.output.Tagged": {
        type: "object",
        properties: { by: { $ref: "#/components/schemas/tag_item.output.By" } },
      },
      "tag_item.output.By": { type: "string" },
      "other_item.input.Tag": { type: "integer" },
    };

    const document = documentWith("/api/items/{id}", {
      parameters: [item, key],
      body,
      output: tagged,
      schemas,
    });

    const ended = await runCli(
      await ioFor(["describe", "tag_item"], { fetch: async () => Response.json(document) }),
    );

    const { "other_item.input.Tag": _other, ...used } = schemas;

    expect(JSON.parse(ended.stdout)).toEqual({
      name: "tag_item",
      does: "Tag an item.",
      allowed: "signed-in",
      method: "PUT",
      path: "/api/items/{id}",
      once: false,
      confirm: false,
      costs: false,
      price: null,
      takesToken: true,
      parameters: [item, key],
      body,
      output: tagged,
      refuses: [{ code: "invalid-input", status: 422, text: "Wrong." }],
      components: { schemas: used },
    });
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

  it("sends the key from the env, so that only a retry gets the same answer", async () => {
    const sent: Sent[] = [];
    const API_TOKEN = await signToken("ana");
    const [key, otherKey] = [crypto.randomUUID(), crypto.randomUUID()];

    const create = async (API_IDEMPOTENCY_KEY: string) => {
      const env = { API_TOKEN, API_IDEMPOTENCY_KEY };
      const args = ["call", "create_tenant", "--key"];

      return runCli(await ioFor(args, { stdin: '{"name":"Team"}', env, sent }));
    };

    const first = await create(key);
    const again = await create(key);
    const other = await create(otherKey);

    expect([first.exitCode, again.exitCode, other.exitCode]).toEqual([0, 0, 0]);
    expect(again.stdout).toBe(first.stdout);
    expect(other.stdout).not.toBe(first.stdout);
    expect(writesOf(sent).map(({ headers }) => headers.get("idempotency-key"))).toEqual([
      key,
      key,
      otherKey,
    ]);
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
        stdin: JSON.stringify({ tenantId: crypto.randomUUID(), name: "New", version: 1, nope: 1 }),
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

      expect(stdout).toContain('"name": "list_tenants"');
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
