import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { ListedAction } from "../../src/server/app/manifest.ts";
import { openApiOf } from "../../src/server/app/openapi.ts";
import { CLIENT_ID } from "../support/idp.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

const app = createApp(testDependencies());
const off = createApp({ ...testDependencies(), signIn: null });

const get = async (path: string, token?: string) =>
  app.request(
    path,
    { headers: token === undefined ? {} : { authorization: `Bearer ${token}` } },
    testEnv(),
  );

interface Operation {
  readonly requestBody?: { readonly required: boolean };
  readonly responses: Readonly<Record<string, { readonly description?: string }>>;
  readonly security: ReadonlyArray<Readonly<Record<string, ReadonlyArray<string>>>>;
  readonly "x-action": {
    readonly refuses: ReadonlyArray<{ readonly status: number; readonly text: string }>;
  };
}

interface Document {
  readonly info: { readonly version: string };
  readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
  readonly components: {
    readonly schemas: Readonly<
      Record<string, { readonly type?: string; readonly maxLength?: number }>
    >;
  };
}

const documentOf = async (instance = app): Promise<Document> => {
  const response = await instance.request("/api/openapi.json", {}, testEnv());

  return response.json();
};

const operations = (document: Document): ReadonlyArray<Operation> =>
  Object.values(document.paths).flatMap((methods) => Object.values(methods));

const usesBearer = (document: Document): boolean =>
  operations(document).some((operation) =>
    operation.security.some((rule) => Object.hasOwn(rule, "bearer")),
  );

describe("the OpenAPI document", () => {
  it("is served as JSON with the same bytes for a caller with a token and one without", async () => {
    const anonymous = await get("/api/openapi.json");
    const signedIn = await get("/api/openapi.json", await signToken("ana"));

    expect(anonymous.status).toBe(200);
    expect(anonymous.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(anonymous.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await signedIn.text()).toBe(await anonymous.text());
  });

  it("names a version of twelve hex characters", async () => {
    expect((await documentOf()).info.version).toMatch(/^[0-9a-f]{12}$/u);
  });

  it("gives every response a description, and a body that the request must have", async () => {
    const document = await documentOf();
    const writes = operations(document).filter((operation) => operation.requestBody !== undefined);

    for (const operation of operations(document)) {
      for (const response of Object.values(operation.responses)) {
        expect(response.description).toEqual(expect.any(String));
      }
    }

    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((operation) => operation.requestBody?.required === true)).toBe(true);
  });

  it("has a text and a status for every code of every action", async () => {
    const document = await documentOf();

    for (const operation of operations(document)) {
      for (const { status, text } of operation["x-action"].refuses) {
        expect(text.length).toBeGreaterThan(0);
        expect(Number.isInteger(status)).toBe(true);
      }
    }
  });

  it("holds nothing private: no record, no back address, no sign-in client", async () => {
    const text = await (await get("/api/openapi.json")).text();

    expect(text).not.toContain('"records"');
    expect(text).not.toContain("backTo");
    expect(text).not.toContain("/auth/callback");
    expect(text).not.toContain(CLIENT_ID);
  });

  it("names bearer only where an action needs a token", async () => {
    const document = await documentOf();

    expect(usesBearer(document)).toBe(true);
  });

  it("uses no bearer when nobody signs in", async () => {
    const document = await documentOf(off);

    expect(usesBearer(document)).toBe(false);
    expect(JSON.stringify(document)).not.toContain('"bearer"');
  });

  it("asks for a token on a priced public action only when someone can sign in", () => {
    const priced: ListedAction = {
      name: "pay_item",
      does: "Pay for the item.",
      allowed: "anyone",
      confirm: false,
      once: false,
      costs: true,
      price: { amount: 500, currency: "eur" },
      records: null,
      refuses: [],
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "null" },
      route: { method: "POST", path: "/api/pay", fields: {}, body: true },
    };

    const securityWith = (signedIn: boolean) => {
      const text = openApiOf([priced], { name: "Test", signedIn, problems: {} }, "abc");

      const document: Document = JSON.parse(text);
      const operation = document.paths["/api/pay"]?.["post"];

      return operation?.security;
    };

    expect(securityWith(false)).toEqual([{}]);
    expect(securityWith(true)).toEqual([{}, { bearer: [] }]);
  });

  it("rewrites a local definition to a schema of the components, and keeps it there", () => {
    const tagged: ListedAction = {
      name: "tag_item",
      does: "Tag the item.",
      allowed: "anyone",
      confirm: false,
      once: false,
      costs: false,
      price: null,
      records: null,
      refuses: [],
      input: {
        type: "object",
        properties: { tag: { $ref: "#/$defs/Tag" } },
        required: ["tag"],
        additionalProperties: false,
        $defs: { Tag: { type: "string", maxLength: 9 } },
      },
      output: { type: "null" },
      route: { method: "POST", path: "/api/tags", fields: { tag: { in: "body" } }, body: true },
    };

    const text = openApiOf([tagged], { name: "Test", signedIn: false, problems: {} }, "abc");
    const document: Document = JSON.parse(text);
    const refs = [...text.matchAll(/"\$ref": "([^"]+)"/gu)].map(([, ref]) => ref);

    expect(refs).toEqual(["#/components/schemas/tag_item.input.Tag"]);
    expect(document.components.schemas["tag_item.input.Tag"]).toEqual({
      type: "string",
      maxLength: 9,
    });
  });
});

describe("the Markdown list of the actions", () => {
  it("is served as Markdown, and names every code as a heading", async () => {
    const response = await get("/api/actions.md");
    const text = await response.text();

    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(text).toContain("\n## unauthenticated\n");
    expect(text).toContain("\n## session-changed\n");
    expect(text).toContain("\n## rate-limited\n");
    expect(text).toContain("\n## internal\n");
  });

  it("is the address that a refusal names, for a code of the API", async () => {
    const refusal = await get("/api/v1/me");
    const body: { readonly type: string; readonly code: string } = await refusal.json();
    const list = await (await get("/api/actions.md")).text();

    expect(refusal.status).toBe(401);
    expect(new URL(body.type).pathname).toBe("/api/actions.md");
    expect(new URL(body.type).hash).toBe(`#${body.code}`);
    expect(list).toContain(`\n## ${body.code}\n`);
  });
});
