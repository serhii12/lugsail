import { describe, expect, it } from "vite-plus/test";

import { type Io, runCli } from "../../scripts/cli.ts";
import { codeOf, documentWith, ID, ioFor, type Sent, sending, writesOf } from "../support/cli.ts";
import { APP_ORIGIN, signToken } from "../support/server.ts";

const broken = () => Promise.reject(new Error("hidden"));

describe("the token and the key of the command line", () => {
  // Follows a redirect like a real fetch, unless the command says not to.
  it.each([
    ["the document", "/api/openapi.json", "network"],
    ["a call", "/api/v1/tenants", "redirect-refused"],
  ])("does not follow a redirect of %s, and ends with 2", async (_case, path, code) => {
    const sent: Sent[] = [];
    const direct = sending(sent);

    const redirecting: Io["fetch"] = async (url, init) => {
      if (url.pathname !== path) {
        return direct(url, init);
      }

      return init?.redirect === "manual"
        ? new Response(null, { status: 302, headers: { location: "https://other.example/" } })
        : direct(new URL("https://other.example/"), init);
    };

    const ended = await runCli(
      await ioFor(["call", "list_tenants"], {
        fetch: redirecting,
        env: { API_TOKEN: await signToken("ana") },
      }),
    );

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe(code);
    expect(sent.filter(({ origin }) => origin !== APP_ORIGIN)).toEqual([]);
  });

  it.each([
    ["a path", "https://api.example/path"],
    ["plain http to a name", "http://api.example"],
    ["a user name", "https://ana@api.example"],
    ["a password", "https://:hidden@api.example"],
    ["a query", "https://api.example/?a=1"],
    ["a hash", "https://api.example/#a"],
    ["no address in it", "api.example"],
  ])("refuses an origin with %s, and sends nothing", async (_case, origin) => {
    const sent: Sent[] = [];
    const ended = await runCli(await ioFor(["list"], { env: { API_ORIGIN: origin }, sent }));

    expect(ended.exitCode).toBe(2);
    expect(codeOf(ended)).toBe("origin-refused");
    expect(ended.stderr).not.toContain("hidden");
    expect(sent).toEqual([]);
  });

  it.each([
    ["starts with two slashes", "//other.example/x", {}],
    ["starts with a slash and a backslash", "/\\other.example/x", {}],
    ["is a whole address", "https://other.example/x", {}],
    ["is a whole address on the same host", `${APP_ORIGIN}/x`, {}],
    ["does not start with a slash", "x", {}],
    ["leaves its place through a value", "/api/items/{id}/x", { item: ".." }],
  ])("sends no token to a path that %s", async (_case, path, input) => {
    const calls: Array<string> = [];
    const parameters = path.includes("{id}") ? [ID] : [];
    const document = documentWith(path, { parameters });

    const ended = await runCli(
      await ioFor(["call", "tag_item", "--key"], {
        stdin: JSON.stringify(input),
        env: { API_TOKEN: "a-token", API_IDEMPOTENCY_KEY: "a-key-of-mine" },
        fetch: async (url) => {
          calls.push(url.href);

          return Response.json(document);
        },
      }),
    );

    expect([ended.exitCode, codeOf(ended)]).toEqual([2, "address-refused"]);
    expect(calls).toEqual([`${APP_ORIGIN}/api/openapi.json`]);
  });

  it.each([
    ["a token with a new line", { API_TOKEN: "hidden\nvalue" }, "malformed-token"],
    [
      "a token with a letter that no header takes",
      { API_TOKEN: "hidden\u2603" },
      "malformed-token",
    ],
    ["a key with a new line", { API_IDEMPOTENCY_KEY: "hidden\nvalue" }, "malformed-key"],
  ])("never shows %s", async (_case, wrong, code) => {
    const sent: Sent[] = [];
    const env = { API_TOKEN: "a-token", API_IDEMPOTENCY_KEY: "a-key-of-mine", ...wrong };
    const stdin = '{"name":"Team"}';

    const ended = await runCli(
      await ioFor(["call", "create_tenant", "--key"], { stdin, env, sent }),
    );

    expect(ended).toEqual({ exitCode: 2, stdout: "", stderr: `{"code":"${code}"}\n` });
    expect(writesOf(sent)).toEqual([]);
  });

  it("shows no text of an error that it does not know", async () => {
    const io = await ioFor(["call", "list_tenants"]);

    expect(await runCli({ ...io, stdin: broken })).toEqual({
      exitCode: 2,
      stdout: "",
      stderr: '{"code":"unexpected"}\n',
    });
  });

  it("sends no header for an empty token", async () => {
    const sent: Sent[] = [];

    const ended = await runCli(
      await ioFor(["call", "list_tenants"], { env: { API_TOKEN: "" }, sent }),
    );

    expect(codeOf(ended)).toBe("unauthenticated");
    expect(sent.map(({ headers }) => headers.has("authorization"))).toEqual([false, false]);
  });

  it.each([
    ["is empty", "{}"],
    ["is no object", "null"],
    ["is no JSON", "<html>"],
    ["has an action with nothing in it", '{"paths":{"/x":{"get":{}}},"components":{"schemas":{}}}'],
    [
      "has an action with no name",
      JSON.stringify(documentWith("/x", {})).replace('"operationId":"tag_item",', ""),
    ],
  ])("ends with 2 for a document that %s", async (_case, text) => {
    const ended = await runCli(await ioFor(["call"], { fetch: async () => new Response(text) }));

    expect([ended.exitCode, codeOf(ended)]).toEqual([2, "malformed-document"]);
  });
});
