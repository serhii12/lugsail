import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import type { HostEnv } from "../../hosting/host.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { pagesAt } from "../../src/server/app/pages.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { RESULT_ID, resultPages } from "../../src/server/e2e/result-page.tsx";
import { cookieJar, SESSION } from "../support/cookies.ts";
import { APP_ORIGIN, deny, testApp, testDependencies, testEnv } from "../support/server.ts";

const { dependencies, idp } = testApp();
const app = createShell(dependencies, new Hono<AppEnv>(), resultPages);

const openWith = (query: string, init: RequestInit = {}, env: Partial<HostEnv> = {}) =>
  app.request(`/__e2e/r${query}`, init, { ...testEnv(), ...env });

const open = (id: string, init: RequestInit = {}, env: Partial<HostEnv> = {}) =>
  openWith(`?id=${id}`, init, env);

const signIn = async () => {
  const jar = cookieJar();
  const login = await app.request("/auth/login", {}, testEnv());

  jar.store(login);

  const back = idp.approve(new URL(login.headers.get("location") ?? ""), "ana");

  const callback = await app.request(
    new URL(`${back.pathname}${back.search}`, APP_ORIGIN).href,
    { headers: { cookie: jar.header() } },
    testEnv(),
  );

  jar.store(callback);
  expect(jar.has(SESSION)).toBe(true);

  return jar.header();
};

const PRIVATE = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

const expectPrivatePage = (response: Response) => {
  expect(Object.fromEntries(response.headers)).toMatchObject(PRIVATE);
  expect(response.headers.get("content-security-policy")).toContain("style-src 'self'");
  expect(response.headers.get("content-security-policy")).not.toMatch(/unsafe-|\*/u);
};

describe("a page made from data", () => {
  it("shows the public fields in the language of the data, and never its ID", async () => {
    const response = await open(RESULT_ID);
    const html = await response.text();

    expect(response.status).toBe(200);
    expectPrivatePage(response);
    expect(html).toContain('<html lang="de">');
    expect(html).toContain("Aus &lt;Papier&gt;");
    expect(html).toContain('data-page="result"');
    expect(html).not.toContain("private-column");
    expect(html).not.toContain(RESULT_ID);
  });

  it("is the same for someone with a session", async () => {
    const signedIn = await open(RESULT_ID, { headers: { cookie: await signIn() } });

    expect(signedIn.status).toBe(200);
    expect(await signedIn.text()).toBe(await (await open(RESULT_ID)).text());
    expect(signedIn.headers.get("set-cookie")).toBeNull();
  });

  it.each([
    ["an ID that nobody has", "x".repeat(43), {}, 404],
    ["something that is no ID", "short", {}, 404],
    ["an ID that is sent twice", `${RESULT_ID}&id=${RESULT_ID}`, {}, 404],
    ["a caller over the limit", RESULT_ID, { API_LIMITER: deny }, 429],
  ])("answers %s with a page", async (_name, id, env, status) => {
    const response = await open(id, {}, env);

    expect(response.status).toBe(status);
    expectPrivatePage(response);
    expect(await response.text()).toContain("<h1");
  });

  it("answers an address with no ID with a page", async () => {
    const response = await openWith("");

    expect(response.status).toBe(404);
    expectPrivatePage(response);
  });

  it("opens from an email that added its own words to the address", async () => {
    expect((await openWith(`?id=${RESULT_ID}&utm_source=mail`)).status).toBe(200);
  });

  // Cloudflare keeps the path of every request in its traces, and only drops the query string.
  it.each(["/:id", "/*", "/of/:id/more"])(
    "stops the start-up with a value in the path: %s",
    (path) => {
      const pages = pagesAt("/r").get(path, (c) => c.body(null, 200));

      expect(() => createShell(testDependencies(), new Hono<AppEnv>(), pages)).toThrow(
        `/r${path} takes a value from its path`,
      );
    },
  );

  it("leaves the API as it is", async () => {
    const response = await app.request("/api/nothing", {}, testEnv());

    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'; frame");
  });
});
