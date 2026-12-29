import { describe, expect, it } from "vite-plus/test";

import { IMMUTABLE } from "../../hosting/headers.ts";
import type { HostEnv } from "../../hosting/host.ts";
import { createApp } from "../../src/server/app/app.ts";
import { testDependencies, testEnv } from "../support/server.ts";

const assetsServing = (
  body: string | null,
  contentType: string,
  status = 200,
  cache = IMMUTABLE,
): HostEnv["ASSETS"] => ({
  fetch: () =>
    Promise.resolve(
      new Response(body, {
        status,
        headers: { "content-type": contentType, "cache-control": cache },
      }),
    ),
});

const request = (assets: HostEnv["ASSETS"], path: string) =>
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

  it("keeps the one-year cache when the browser has the file already", async () => {
    const response = await request(assetsServing(null, "text/javascript", 304), "/assets/app.js");

    expect(response.status).toBe(304);
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it.each([200, 304])("adds no long cache of its own to a file (%i)", async (status) => {
    const short = "public, max-age=0, must-revalidate";
    const assets = assetsServing(null, "text/javascript", status, short);
    const response = await request(assets, "/assets/logo.js");

    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe(short);
  });

  it.each([500])("never caches a failed asset answer (%i)", async (status) => {
    const response = await request(assetsServing("no", "text/plain", status), "/assets/app.js");

    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(headersOf(response)).toEqual(STRICT_HEADERS);
  });
});
