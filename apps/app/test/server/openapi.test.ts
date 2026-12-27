import { isDeepStrictEqual } from "node:util";

import type { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { operationOf, operationsOf, readPublished } from "../support/published.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";
import { memoryShop } from "../support/shop.ts";

const app = createApp(testDependencies());

const securityIn = async (shop: Hono<AppEnv>) =>
  Object.fromEntries(
    operationsOf(await readPublished(shop)).map(({ operationId, security }) => [
      operationId,
      security,
    ]),
  );

describe("the OpenAPI document", () => {
  it("names a version of twelve hex characters", async () => {
    expect((await readPublished(app)).info.version).toMatch(/^[0-9a-f]{12}$/u);
  });

  it("gives every response a description, and a body that the request must have", async () => {
    const operations = operationsOf(await readPublished(app));
    const answers = operations.flatMap(({ responses }) => Object.values(responses));
    const bodies = operations.flatMap(({ requestBody }) => requestBody ?? []);

    expect(answers.filter(({ description = "" }) => description === "")).toEqual([]);
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.filter(({ required }) => !required)).toEqual([]);
  });

  it("asks for a token exactly where one is needed, and offers it where it helps", async () => {
    const off = memoryShop({ hasSignIn: false }).app;

    const { read_job: job, read_order: order, ...others } = await securityIn(app);

    expect([job, order]).toEqual([[{}], [{}]]);
    expect(Object.keys(others)).toContain("list_tenants");
    expect(
      Object.values(others).filter((rules) => !isDeepStrictEqual(rules, [{ bearer: [] }])),
    ).toEqual([]);
    expect(await securityIn(memoryShop().app)).toMatchObject({
      buy_result: [{}, { bearer: [] }],
      read_order: [{}],
    });
    // With no sign-in, a token does nothing for anyone.
    expect(await securityIn(off)).toMatchObject({ buy_result: [{}], read_order: [{}] });
    expect(JSON.stringify(await readPublished(off))).not.toContain('"bearer"');
  });

  it("says where the tenant ID goes, with the form that the server takes", async () => {
    const { parameters } = operationOf(await readPublished(app), "rename_tenant");
    const tenants = parameters.filter(({ name }) => name === "tenantId");

    expect(tenants).toMatchObject([
      { in: "path", required: true, schema: { type: "string", format: "uuid" } },
    ]);
    expect("not-a-tenant").not.toMatch(new RegExp(tenants[0]?.schema.pattern ?? "", "u"));
    expect(crypto.randomUUID()).toMatch(new RegExp(tenants[0]?.schema.pattern ?? "", "u"));
  });
});

const keyOf = async (shop: Hono<AppEnv>, name: string) =>
  operationOf(await readPublished(shop), name).parameters.find(
    (parameter) => parameter.name === "idempotency-key",
  );

describe("the headers in the document", () => {
  it("name the key on every write, and ask for it when the action is once", async () => {
    expect(await keyOf(app, "create_tenant")).toMatchObject({ in: "header", required: true });
    expect(await keyOf(app, "rename_tenant")).toMatchObject({ in: "header", required: false });
    expect(await keyOf(app, "read_tenant")).toBeUndefined();
  });

  it("promise a read no refusal about a key that it never looks at", async () => {
    const reads = Object.values((await readPublished(app)).paths).flatMap(({ get }) => get ?? []);
    const codes = reads.flatMap((read) => read["x-action"].refuses.map(({ code }) => code));

    expect(reads.length).toBeGreaterThan(3);
    expect(codes.filter((code) => code.startsWith("idempotency-key"))).toEqual([]);
  });

  it.each([
    ["for someone signed in", "a-key-of-mine", true, true],
    ["for someone signed in, too short", "seven77", true, false],
    ["for someone signed in, with a space", "a key of mine", true, false],
    ["for someone signed in, too long", "k".repeat(256), true, false],
    ["for anyone", "0190a5d6-3a4f-7c11-8b22-1f2e3d4c5b6a", false, true],
    ["for anyone, that others can guess", "a-key-of-mine", false, false],
    ["for anyone, in upper case", "0190A5D6-3A4F-7C11-8B22-1F2E3D4C5B6A", false, false],
  ])("give the form of a key %s: %s", async (_case, key, hasAccount, isGood) => {
    const shop = memoryShop();

    const shown = hasAccount
      ? await keyOf(app, "sign_out_everywhere")
      : await keyOf(shop.app, "buy_result");

    const response = hasAccount
      ? await app.request(
          "/api/v1/sessions",
          {
            method: "DELETE",
            headers: { authorization: `Bearer ${await signToken("ana")}`, "idempotency-key": key },
          },
          testEnv(),
        )
      : await shop.buy(key);

    expect(new RegExp(shown?.schema.pattern ?? "", "u").test(key)).toBe(isGood);
    expect(response.status !== 400).toBe(isGood);
  });

  it("do not ask for the check against bots from a caller that it is not for", async () => {
    const withCheck = memoryShop({ botCheck: () => Promise.resolve(false) });
    const { parameters } = operationOf(await readPublished(withCheck.app), "buy_result");
    const headers = await withCheck.signedIn("ana", "token");

    expect(parameters.find(({ name }) => name === "cf-turnstile-response")).toMatchObject({
      required: false,
    });
    expect((await withCheck.buy(undefined, undefined, { headers })).status).toBe(402);
    expect((await memoryShop().buy()).status).toBe(402);
  });
});
