import type { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { STATUS } from "../../src/server/app/refusals.ts";
import { jsonOf } from "../support/http.ts";
import { CLIENT_ID } from "../support/idp.ts";
import { deny, signToken, testDependencies, testEnv } from "../support/server.ts";
import { memoryShop } from "../support/shop.ts";

const app = createApp(testDependencies());

const DOCUMENTS = ["/api/openapi.json", "/api/actions.md"] as const;

describe("both public documents", () => {
  // Each app is new, because the first request makes the documents that all the others get.
  it.each([
    { hasSignIn: true, first: "a caller with a token" },
    { hasSignIn: true, first: "a caller with none" },
    { hasSignIn: false, first: "a caller with a token" },
    { hasSignIn: false, first: "a caller with none" },
  ])(
    "are the same for all and hold nothing private: sign-in $hasSignIn, first $first",
    async ({ hasSignIn, first }) => {
      const { send } = memoryShop({ hasSignIn });
      const token = { headers: { authorization: `Bearer ${await signToken("ana")}` } };
      const callers = first === "a caller with a token" ? [token, {}] : [{}, token];

      const readBoth = async (caller: (typeof callers)[number] = {}) =>
        Promise.all(DOCUMENTS.map(async (path) => (await send(path, caller)).text()));

      const texts = await readBoth(callers[0]);

      expect(await readBoth(callers[1])).toEqual(texts);

      for (const one of texts) {
        expect(one).toContain("buy_result");

        // The title, the page and the way back of the prices in the shop, and who asked.
        for (const secret of ["Full result", "Poster", "/r?id=", "/posters?all=1", "backTo"]) {
          expect(one).not.toContain(secret);
        }

        for (const secret of ['"title": "P', '"page"', '"records"', "/auth/", CLIENT_ID, "ana"]) {
          expect(one).not.toContain(secret);
        }
      }
    },
  );

  it("name no audit event of a real action", async () => {
    const texts = await Promise.all(
      DOCUMENTS.map(async (path) => (await app.request(path, {}, testEnv())).text()),
    );

    expect(texts.join("")).toContain("rename_tenant");
    expect(texts.join("")).not.toContain("tenant.renamed");
  });

  it("are served with their type, for a cache of five minutes", async () => {
    const headers = await Promise.all(
      DOCUMENTS.map(async (path) => {
        const response = await app.request(path, {}, testEnv());

        return [response.headers.get("content-type"), response.headers.get("cache-control")];
      }),
    );

    expect(headers).toEqual([
      ["application/json; charset=utf-8", "public, max-age=300"],
      ["text/markdown; charset=utf-8", "public, max-age=300"],
    ]);
  });

  it.each(DOCUMENTS)("limit each caller, also once the text is made: %s", async (path) => {
    const fresh = createApp(testDependencies());

    const statusWith = async (API_LIMITER: typeof deny) =>
      (await fresh.request(path, {}, { ...testEnv(), API_LIMITER })).status;

    expect(await statusWith(deny)).toBe(429);
    expect(await statusWith(testEnv().API_LIMITER)).toBe(200);
    expect(await statusWith(deny)).toBe(429);
  });
});

const headingsOf = async (shop: Hono<AppEnv>) => {
  const text = await (await shop.request("/api/actions.md", {}, testEnv())).text();
  const [, codes = ""] = text.split("\n## The codes of a refusal\n");

  return [...codes.matchAll(/^## (.+)\n\nStatus (\d+)\. .+$/gmu)].map(([, code, status]) => [
    code,
    Number(status),
  ]);
};

describe("the Markdown list of the actions", () => {
  it("has each code of the API and of its own actions once, with the status", async () => {
    const own = ["already-member", "is-owner", "last-owner", "personal-workspace"];

    expect(await headingsOf(app)).toEqual([
      ...Object.entries(STATUS),
      ...[...own, "version-conflict"].map((code) => [code, 409]),
    ]);
    // Nothing here runs the actions of tenants, so their codes are not here.
    expect(await headingsOf(memoryShop().app)).toEqual([
      ...Object.entries(STATUS),
      ["not-paid", 409],
    ]);
  });

  it("is where the type of a refusal leads, for a code of the API and one of an action", async () => {
    const own = createApp(testDependencies());

    const send = async (
      path: string,
      method: string,
      body: Readonly<Record<string, string | number>>,
    ) =>
      own.request(
        `/api/v1/tenants${path}`,
        {
          method,
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${await signToken("ana")}`,
            "idempotency-key": crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        },
        testEnv(),
      );

    const { id } = await jsonOf<{ id: string }>(await send("", "POST", { name: "Team" }));
    const stale = await send(`/${id}`, "PATCH", { name: "New", version: 9 });
    const unknown = await own.request("/api/v1/me", {}, testEnv());
    const headings = (await headingsOf(own)).map(([code]) => code);

    const links = await Promise.all(
      [stale, unknown].map(async (response) => {
        const { type } = await jsonOf<{ type: string }>(response);

        return new URL(type);
      }),
    );

    expect(links.map(({ pathname, hash }) => [pathname, hash])).toEqual([
      ["/api/actions.md", "#version-conflict"],
      ["/api/actions.md", "#unauthenticated"],
    ]);
    expect(headings).toEqual(expect.arrayContaining(["version-conflict", "unauthenticated"]));
  });
});
