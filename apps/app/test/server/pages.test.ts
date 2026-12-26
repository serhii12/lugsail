import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import type { AppEnv } from "../../src/server/app/env.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { RESULT_ID, resultPages } from "../../src/server/e2e/result-page.tsx";
import { SESSION } from "../support/cookies.ts";
import { deny, testDependencies, testEnv } from "../support/server.ts";

const app = createShell(testDependencies(), new Hono<AppEnv>(), resultPages);

const open = (id: string, init: RequestInit = {}, env: Partial<Env> = {}) =>
  app.request(`/__e2e/r/${id}`, init, { ...testEnv(), ...env });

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
    const signedIn = await open(RESULT_ID, { headers: { cookie: `${SESSION}=any` } });

    expect(await signedIn.text()).toBe(await (await open(RESULT_ID)).text());
    expect(signedIn.headers.get("set-cookie")).toBeNull();
  });

  it.each([
    ["an ID that nobody has", "x".repeat(43), {}, 404],
    ["something that is no ID", "short", {}, 404],
    ["a caller over the limit", RESULT_ID, { API_LIMITER: deny }, 429],
  ])("answers %s with a page", async (_name, id, env, status) => {
    const response = await open(id, {}, env);

    expect(response.status).toBe(status);
    expectPrivatePage(response);
    expect(await response.text()).toContain("<h1");
  });

  it("leaves the API as it is", async () => {
    const response = await app.request("/api/nothing", {}, testEnv());

    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'; frame");
  });
});
