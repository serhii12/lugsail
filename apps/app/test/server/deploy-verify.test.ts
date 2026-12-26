import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";

import { Effect, Layer, Schema } from "effect";
import { afterEach, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { DatabaseProbe } from "../../src/server/foundation/database-probe.ts";
import { memoryServices, testDependencies, testEnv } from "../support/server.ts";

const SCRIPT = join(import.meta.dirname, "../../scripts/deploy-verify.ts");

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
});

type State = "ready" | "unsafe-role";

const Port = Schema.Struct({ port: Schema.Number });

const answerAs = async (version: string, state: State, path: string) => {
  const app = createApp({
    ...testDependencies(),
    services: (env) =>
      Layer.merge(
        memoryServices()(env),
        Layer.succeed(DatabaseProbe)({ check: Effect.succeed(state) }),
      ),
  });

  const VERSION = { ...testEnv().VERSION, tag: version };
  const response = await app.request(path, {}, { ...testEnv(), VERSION });

  return { status: response.status, body: await response.text() };
};

// The real app over HTTP. Each request takes the next answer, and the last one repeats.
const serve = async (answers: ReadonlyArray<{ version: string; state?: State }>) => {
  let count = 0;

  const server = createServer((request, response) => {
    const { version, state = "ready" } = answers[Math.min(count, answers.length - 1)]!;

    const reply = async () => {
      const { status, body } = await answerAs(version, state, request.url ?? "/");

      response.writeHead(status, { "content-type": "application/json" });
      response.end(body);
    };

    count += 1;
    void reply();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  stop = () => server.close();

  return `http://127.0.0.1:${Schema.decodeUnknownSync(Port)(server.address()).port}`;
};

const verify = (args: ReadonlyArray<string>) =>
  new Promise<{ code: number | string | null; output: string }>((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : (error.code ?? null), output: stdout + stderr });
    });
  });

it("passes when the deployed version is ready", async () => {
  const origin = await serve([{ version: "new" }]);

  expect(await verify(["new", "--origin", origin])).toEqual({
    code: 0,
    output: `Version new is ready at ${origin}.\n`,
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

it("fails at the limit when another version runs", async () => {
  const origin = await serve([{ version: "old" }]);

  expect(await verify(["new", "--origin", origin, "--limit", "1"])).toEqual({
    code: 1,
    output: `Version new was not ready at ${origin} within 1 seconds. Last answer: version "old" is running.\n`,
  });
});

it("fails at the limit when the app is not ready", async () => {
  const origin = await serve([{ version: "new", state: "unsafe-role" }]);
  const { code, output } = await verify(["new", "--origin", origin, "--limit", "1"]);

  expect(code).toBe(1);
  expect(output).toContain("Last answer: HTTP 503.");
});

it("fails at the limit when nothing answers", async () => {
  const { code, output } = await verify(["new", "--origin", "http://127.0.0.1:1", "--limit", "1"]);

  expect(code).toBe(1);
  expect(output).toContain("Last answer: none.");
});

it.each([[[]], [[""]], [["new", "--limit", "soon"]]])("refuses the arguments %j", async (args) => {
  const { code, output } = await verify(args);

  expect(code).toBe(1);
  expect(output).toContain("Usage:");
});
