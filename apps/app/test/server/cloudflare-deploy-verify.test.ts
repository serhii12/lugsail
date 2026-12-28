import { existsSync } from "node:fs";
import { createServer as createTlsServer } from "node:https";
import { createServer as createSocketServer } from "node:net";

import { describe, expect, it } from "vite-plus/test";

import { createCertificate } from "../support/certificate.ts";
import {
  answerAs,
  failure,
  listen,
  type Release,
  resultFile,
  serve,
  setUpVerify,
  stopServer,
  verify,
} from "../support/cloudflare-verify.ts";

setUpVerify();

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

    stopServer();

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
