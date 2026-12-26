// /assets/*: a real file passes through untouched, a missing one is a 404 problem body.
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { testDependencies, testEnv } from "../support/server.ts";

const assetsServing = (body: string, contentType: string, status = 200): Fetcher =>
  ({
    fetch: () =>
      Promise.resolve(
        new Response(body, {
          status,
          // What the binding sends: its own default cache header, no _headers rules.
          headers: { "content-type": contentType, "cache-control": "public, max-age=0" },
        }),
      ),
    connect: () => {
      throw new Error("not used");
    },
  }) satisfies Fetcher;

const request = (assets: Fetcher, path: string) =>
  createApp(testDependencies()).request(path, {}, { ...testEnv(), ASSETS: assets });

const STRICT_HEADERS = {
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
};

const headersOf = (response: Response) =>
  Object.fromEntries(Object.keys(STRICT_HEADERS).map((name) => [name, response.headers.get(name)]));

describe("hashed assets", () => {
  it("serves a real file with the one-year cache and nosniff headers", async () => {
    const response = await request(assetsServing("export {}", "text/javascript"), "/assets/app.js");

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("export {}");
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(headersOf(response)).toEqual(STRICT_HEADERS);
  });

  it.each([404, 500, 503])("never caches a failed asset answer (%i)", async (status) => {
    const response = await request(assetsServing("no", "text/plain", status), "/assets/app.js");

    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(headersOf(response)).toEqual(STRICT_HEADERS);
  });

  it("answers 404 when the SPA fallback would serve HTML", async () => {
    const response = await request(assetsServing("<!doctype html>", "text/html"), "/assets/old.js");

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(headersOf(response)).toEqual(STRICT_HEADERS);
  });
});
