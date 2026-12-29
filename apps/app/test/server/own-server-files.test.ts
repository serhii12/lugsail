import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import type { HostEnv } from "../../hosting/host.ts";
import { staticFiles } from "../../hosting/own-server/static-files.ts";
import { SERVING } from "../../hosting/serving.ts";
import { createApp } from "../../src/server/app/app.ts";
import { testDependencies, testEnv } from "../support/server.ts";

const outer = mkdtempSync(join(tmpdir(), "files-"));

const BUILD = {
  "index.html": "home",
  "404.html": "missing",
  "app-shell.html": "shell",
  "es/index.html": "inicio",
  "es/404.html": "falta",
  "blog/ink.html": "ink",
  "blog/ink.md": "# Ink",
  "blog/café.html": "coffee",
  "site/view.js": "view",
  "site/view-10000001.js": "hashed view",
  "site/deep/view-10000001.js": "nested view",
  "site/view-1000001.js": "seven characters",
  "site/view-10000001": "no extension",
  "assets/x.js": "x",
  "assets/x-10000001.js": "hashed x",
  ".vite/manifest.json": "private",
};

let files: HostEnv["ASSETS"];

beforeAll(async () => {
  writeFileSync(join(outer, "secret.txt"), "secret");

  for (const [name, text] of Object.entries(BUILD)) {
    mkdirSync(dirname(join(outer, "client", name)), { recursive: true });
    writeFileSync(join(outer, "client", name), text);
  }

  files = await staticFiles(join(outer, "client"), SERVING);
});

afterAll(() => {
  rmSync(outer, { recursive: true, force: true });
});

const ask = async (address: string, init: RequestInit = {}) => {
  const response = await files.fetch(new Request(`http://localhost${address}`, init));

  return { response, status: response.status, text: await response.text() };
};

describe("the files of the build", () => {
  it.each([
    ["/", 200, "home"],
    ["/blog/ink", 200, "ink"],
    ["/blog/ink.md", 200, "# Ink"],
    ["/blog/caf%C3%A9", 200, "coffee"],
    ["/signin", 200, "shell"],
    ["/nothing", 404, "missing"],
    ["/es/deep/nothing", 404, "falta"],
    ["/%zz", 404, "missing"],
    ["/es/%zz", 404, "falta"],
    ["/blog/ink.%256dd", 404, "missing"],
    ["/.vite/manifest.json", 404, "missing"],
    ["/../secret.txt", 404, "missing"],
    ["/%2e%2e/secret.txt", 404, "missing"],
    ["/..%2fsecret.txt", 404, "missing"],
    ["/blog/..%2f..%2f..%2fsecret.txt", 404, "missing"],
  ])("answer %s with %i and %j", async (address, status, text) => {
    expect(await ask(address)).toMatchObject({ status, text });
  });

  it("lead each other way to write an address to its one address, with the query", async () => {
    const { response } = await ask("/es?from=mail");

    expect([response.status, response.headers.get("location")]).toEqual([307, "/es/?from=mail"]);
  });

  it.each(["/blog/ink", "/nothing", "/es"])(
    "have the policy of the pages at %s",
    async (address) => {
      const { headers } = (await ask(address)).response;

      expect(headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
    },
  );

  it.each([
    ["/blog/ink.%6dd", "/blog/ink.md"],
    ["/%73ite/view.js", "/site/view.js"],
    ["/%73ite/view-10000001.js", "/site/view-10000001.js"],
    ["/%62log/ink", "/blog/ink"],
  ])("are the same file with the same headers at %s and %s", async (coded, plain) => {
    const [first, second] = [await ask(coded), await ask(plain)];

    expect([first.status, first.text]).toEqual([200, second.text]);
    expect([...first.response.headers]).toEqual([...second.response.headers]);
  });

  it("have the headers of every rule that fits, and a type", async () => {
    const markdown = (await ask("/blog/ink.md")).response.headers;
    const page = (await ask("/blog/ink")).response.headers;

    expect(markdown.get("x-robots-tag")).toBe("noindex");
    expect(markdown.get("content-type")).toMatch(/^text\/markdown/u);
    expect(page.get("x-robots-tag")).toBeNull();
    expect(page.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.get("cache-control")).toBe("public, max-age=0, must-revalidate");
  });

  it.each([
    ["/site/view-10000001.js", 200, "public, max-age=31536000, immutable"],
    ["/site/deep/view-10000001.js", 200, "public, max-age=31536000, immutable"],
    ["/assets/x-10000001.js", 200, "public, max-age=31536000, immutable"],
    ["/assets/x.js", 200, "public, max-age=0, must-revalidate"],
    ["/site/view-1000001.js", 200, "public, max-age=0, must-revalidate"],
    ["/site/view-10000001", 200, "public, max-age=0, must-revalidate"],
    ["/site/view.js", 200, "public, max-age=0, must-revalidate"],
    ["/site/view-missing1.js", 404, "public, max-age=0, must-revalidate"],
  ])("at %s answer %i with the cache rule %j", async (address, status, cache) => {
    const answers = await Promise.all(["GET", "HEAD"].map((method) => ask(address, { method })));

    expect(
      answers.map(({ response }) => [response.status, response.headers.get("cache-control")]),
    ).toEqual([
      [status, cache],
      [status, cache],
    ]);
  });

  it.each([
    ["/assets/x-10000001.js", 200, "public, max-age=31536000, immutable"],
    ["/%61ssets/x-10000001.js", 200, "public, max-age=31536000, immutable"],
    ["/assets/x.js", 200, "public, max-age=0, must-revalidate"],
    ["/assets/x-missing1.js", 404, "no-store"],
  ])("through the server at %s answer %i with %j", async (address, status, cache) => {
    const app = createApp(testDependencies());
    const response = await app.request(address, {}, { ...testEnv(), ASSETS: files });

    expect([response.status, response.headers.get("cache-control")]).toEqual([status, cache]);
  });

  it("keep the long cache of a file that the browser has already", async () => {
    const address = "/site/view-10000001.js";
    const etag = (await ask(address)).response.headers.get("etag") ?? "";
    const { response } = await ask(address, { headers: { "if-none-match": etag } });

    expect([response.status, response.headers.get("cache-control")]).toEqual([
      304,
      "public, max-age=31536000, immutable",
    ]);
  });

  it("are not sent again when the browser has them, and take no other method", async () => {
    const etag = (await ask("/blog/ink")).response.headers.get("etag") ?? "";
    const again = await ask("/blog/ink", { headers: { "if-none-match": etag } });
    const other = await ask("/blog/ink", { headers: { "if-none-match": '"old"' } });
    const head = await ask("/blog/ink", { method: "HEAD" });
    const post = await ask("/blog/ink", { method: "POST" });

    expect([again.status, again.text]).toEqual([304, ""]);
    expect(other.status).toBe(200);
    expect([head.status, head.text]).toEqual([200, ""]);
    expect(post.status).toBe(405);
  });

  it("stay missing for a browser that has the page of a missing file", async () => {
    const etag = (await ask("/nothing")).response.headers.get("etag") ?? "";
    const again = await ask("/nothing", { headers: { "if-none-match": etag } });

    expect(etag).not.toBe("");
    expect([again.status, again.text]).toEqual([404, "missing"]);
  });
});
