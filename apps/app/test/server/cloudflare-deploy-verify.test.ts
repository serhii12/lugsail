import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer as createTlsServer } from "node:https";
import { createServer as createSocketServer } from "node:net";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { createCertificate } from "../support/certificate.ts";
import {
  answerAs,
  checkOnce,
  listen,
  readyAs,
  type Release,
  resultFile,
  SCRIPT,
  scripted,
  serve,
  setUpVerify,
  stopServer,
  verify,
} from "../support/cloudflare-verify.ts";

setUpVerify();

it("passes when the deployed version is ready", async () => {
  const origin = await serve({ version: "new" });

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
  const notReady = await answerAs({ version: "new", state: "unsafe-role" }, "/api/health/ready");
  const { check, pauses } = scripted([readyAs("old"), notReady, readyAs("new")]);
  const { verdict, asked } = await check(20);

  expect(verdict).toBe("ready");
  expect(pauses).toEqual([2_000, 2_000]);
  expect(asked.map(({ problem }) => problem)).toEqual([
    'wrong version, "old" is running',
    "HTTP 503",
    null,
    null,
    null,
  ]);
});

// A request takes half a second here and a pause takes two.
it.each([
  [2.5, 1],
  [2.501, 2],
  [10, 4],
])("with a limit of %d seconds, it asks %d times", async (limitSeconds, times) => {
  const { check, requests } = scripted([readyAs("old")]);

  expect((await check(limitSeconds)).verdict).toBe("not ready");
  expect(requests).toHaveLength(times);
});

const noAddress = (code: string) =>
  new TypeError("fetch failed", { cause: Object.assign(new Error("planted"), { code }) });

describe("at the limit, it says what is wrong:", () => {
  it("another version", async () => {
    expect(await scripted([readyAs("old")]).check(1)).toMatchObject({
      verdict: "not ready",
      lastProblem: 'wrong version, "old" is running',
    });
  });

  it.each<[string, Release]>([
    ["with a database that is behind", { version: "new", state: "schema-behind" }],
    ["with a blank secret", { version: "new", secret: " " }],
  ])("an app %s", async (_name, release) => {
    const answer = await answerAs(release, "/api/health/ready");

    expect(await scripted([answer]).check(1)).toMatchObject({
      verdict: "not ready",
      lastProblem: "HTTP 503",
    });
  });

  it.each([["a status that is not ready", '{"status":"not ready","version":"new"}']])(
    "%s, also with HTTP 200",
    async (_name, body) => {
      expect(await scripted([{ status: 200, body }]).check(1)).toMatchObject({
        verdict: "not ready",
        lastProblem: "HTTP 200, but not the answer of a ready app",
      });
    },
  );

  it.each(["ENOTFOUND", "EAI_AGAIN"])("an address that does not exist (%s)", async (code) => {
    const problem = `bad address (${code})`;

    expect(await scripted([noAddress(code)]).check(1)).toMatchObject({
      verdict: "not ready",
      lastProblem: problem,
      asked: [{ status: null, contentType: null, problem }],
    });
  });

  it("a server that is down", async () => {
    const port = await listen(createSocketServer());

    stopServer();

    expect(await checkOnce(`http://127.0.0.1:${port}`)).toMatchObject({
      verdict: "not ready",
      lastProblem: "no connection (ECONNREFUSED)",
    });
  });

  it("a certificate that nobody trusts", async () => {
    const certificate = createCertificate("localhost");

    const port = await listen(
      createTlsServer(certificate, (_request, response) => response.end("{}")),
    );

    certificate.dispose();

    expect(await checkOnce(`https://localhost:${port}`)).toMatchObject({
      verdict: "not ready",
      lastProblem: expect.stringMatching(/^bad certificate \(/u),
    });
  });

  // A slow machine can only make this answer more certain, so the limit of one second is safe.
  it("a server that never answers", async () => {
    const origin = `http://127.0.0.1:${await listen(createSocketServer())}`;

    expect(await verify(["new", "--origin", origin, "--limit", "1"])).toEqual({
      code: 1,
      output: `Version new was not ready at ${origin} within 1 seconds. Last answer: too slow, no answer in time.\n`,
    });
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

it("does nothing when another file imports it", () => {
  const code = `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); console.log(process.exitCode)`;

  expect(
    execFileSync(process.execPath, ["--input-type=module", "--eval", code], { encoding: "utf8" }),
  ).toBe("undefined\n");
});
