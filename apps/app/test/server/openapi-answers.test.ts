import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { publicArea, signedInArea } from "../../src/server/app/areas.ts";
import { serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import type { PaymentProblem } from "../../src/server/app/problem.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { jsonOf } from "../support/http.ts";
import { misfits, operationOf, readPublished } from "../support/published.ts";
import { askIn } from "../support/purchases.ts";
import { requestsTo } from "../support/requests.ts";
import { deny, testApp } from "../support/server.ts";
import { newShop } from "../support/shop.ts";

type Case = readonly [name: string, status: number, response: Response];

// The answers with another status than the case says, or that the document describes in another way.
const wrongOf = async (shop: Hono<AppEnv>, cases: ReadonlyArray<Case>) => {
  const document = await readPublished(shop);

  const checked = await Promise.all(
    cases.map(async ([name, status, response]) => ({
      name,
      status,
      got: response.status,
      problems: await misfits(document, name, response),
    })),
  );

  return checked.filter(({ status, got, problems }) => status !== got || problems.length > 0);
};

const JSON_BODY = { "content-type": "application/json" };

describe("a real answer fits the document", () => {
  it("of a thing that is sold", async () => {
    const shop = newShop({ botCheck: async (c) => c.req.header("x-test-bot") === undefined });
    const { app: sold, buy, send, stripe, readOrder, readResult } = shop;
    const key = crypto.randomUUID();
    const unpaid = await buy(key);
    const ask = await askIn(unpaid.clone());
    const unread = await readResult(ask.id);

    stripe.pay(ask.payAt);

    const post = (body: string, headers: Record<string, string> = JSON_BODY) =>
      send("/api/public/results", { method: "POST", form: body, headers });

    const cases: ReadonlyArray<Case> = [
      ["buy_result", 402, unpaid],
      ["read_full_result", 409, unread],
      ["buy_result", 201, await buy(key)],
      ["buy_result", 422, await buy(key, { text: "other" })],
      ["buy_result", 422, await buy(undefined, { text: "hello", amount: 1 })],
      ["buy_result", 403, await buy(undefined, undefined, { headers: { "x-test-bot": "1" } })],
      ["buy_result", 400, await post("{")],
      ["buy_result", 400, await post('{"text":"hello"}')],
      ["buy_result", 415, await post("{}", { "content-type": "text/plain" })],
      ["read_full_result", 200, await readResult(ask.id)],
      ["read_order", 200, await readOrder(ask.id)],
      ["read_order", 404, await readOrder("short")],
      ["resend_links", 200, await shop.resendLinks("ana@example.com")],
      ["resend_links", 422, await shop.resendLinks("nobody")],
      ["read_order", 429, await send("/api/public/orders", { env: { API_LIMITER: deny } })],
    ];

    expect(await wrongOf(sold, cases)).toEqual([]);
  });

  it("only with the place to pay in a 402", async () => {
    const { app, buy } = newShop();
    const unpaid = await buy();
    const { payment: _payment, ...rest } = await jsonOf<PaymentProblem>(unpaid.clone());
    const headers = { "content-type": "application/problem+json" };
    const without = Response.json(rest, { status: 402, headers });
    const document = await readPublished(app);

    expect(await misfits(document, "buy_result", unpaid)).toEqual([]);
    expect(await misfits(document, "buy_result", without)).toEqual([
      "402  must have required property 'payment'",
    ]);
  });

  it("of an action for people with an account", async () => {
    const { dependencies, idp } = testApp();
    const own = createApp(dependencies);
    const { send, signedIn } = requestsTo(own, idp);
    const ana = await signedIn("ana", "session");
    const zoe = await signedIn("zoe", "token");
    const oldPage = { ...ana, "x-page-user": "bob" };
    const path = "/api/v1/tenants";
    const key = { "idempotency-key": crypto.randomUUID() };
    const create = { method: "POST", json: { name: "Team" } };
    const created = await send(path, { ...create, headers: { ...ana, ...key } });
    const { id } = await jsonOf<{ id: string }>(created.clone());
    const one = `${path}/${id}`;
    const rename = { method: "PATCH", json: { name: "New", version: 1 } };

    const cases: ReadonlyArray<Case> = [
      ["create_tenant", 201, created],
      ["create_tenant", 400, await send(path, { ...create, headers: ana })],
      [
        "create_tenant",
        400,
        await send(path, { method: "POST", form: "{", headers: { ...ana, ...JSON_BODY } }),
      ],
      ["create_tenant", 409, await send(path, { ...create, headers: { ...oldPage, ...key } })],
      ["list_tenants", 200, await send(path, { headers: ana })],
      ["list_tenants", 401, await send(path)],
      ["list_tenants", 409, await send(path, { headers: oldPage })],
      ["list_tenants", 422, await send(`${path}?limit=many`, { headers: ana })],
      ["read_tenant", 404, await send(one, { headers: zoe })],
      ["rename_tenant", 200, await send(one, { ...rename, headers: ana })],
      ["rename_tenant", 409, await send(one, { ...rename, headers: ana })],
      ["rename_tenant", 409, await send(one, { ...rename, headers: oldPage })],
      [
        "rename_tenant",
        403,
        await send(one, { ...rename, headers: { ...ana, "sec-fetch-site": "cross-site" } }),
      ],
      ["leave_tenant", 403, await send(`${one}/leave`, { method: "POST", headers: ana })],
      ["list_members", 200, await send(`${one}/members`, { headers: ana })],
      [
        "sign_out_everywhere",
        204,
        await send("/api/v1/sessions", { method: "DELETE", headers: ana }),
      ],
    ];

    expect(await wrongOf(own, cases)).toEqual([]);
  });
});

const Text = Schema.String.check(Schema.isMaxLength(9));

class Label extends Schema.Class<Label>("Label")({
  text: Text,
  size: Schema.Int,
  note: Schema.optionalKey(Text),
}) {}

const Tag = Text.annotate({ identifier: "Tag" });

// Two schemas with one name. A reader must not take one for the other.
const Item = Schema.Struct({ text: Text }).annotate({ identifier: "Item" });
const OtherItem = Schema.Struct({ size: Schema.Int }).annotate({ identifier: "Item" });

const named = implement(
  {
    addLabel: action({
      name: "add_label",
      does: "Add a label.",
      allowed: "anyone",
      input: Label,
      output: Schema.Struct({ one: Item, other: OtherItem }),
      refuses: [],
    }),
    tagItem: action({
      name: "tag_item",
      does: "Tag an item.",
      allowed: "signed-in",
      input: Schema.Struct({ item: Tag, size: Schema.Int, tag: Tag }).annotate({
        identifier: "Fields",
      }),
      output: Schema.Struct({ size: Schema.Int }).annotate({ identifier: "Tagged" }),
      refuses: [],
    }),
    clearItems: action({
      name: "clear_items",
      does: "Clear the items.",
      allowed: "anyone",
      input: Schema.Struct({ all: Schema.Boolean }),
      output: Schema.Null.annotate({ identifier: "Nothing" }),
      refuses: [],
    }),
  },
  {
    addLabel: (_call, { text, size }) => Effect.succeed({ one: { text }, other: { size } }),
    tagItem: (_call, { size }) => Effect.succeed({ size }),
    clearItems: () => Effect.succeed(null),
  },
);

describe("an input or an output with a name", () => {
  const { dependencies, idp } = testApp();

  const labels = createShell(
    dependencies,
    new Hono<AppEnv>()
      .route(
        "/public",
        publicArea(dependencies.signIn)
          .post("/labels", serveJson(named.addLabel, { respond: (c, made) => c.json(made, 201) }))
          .post("/clear", serveJson(named.clearItems, { respond: (c) => c.body(null, 204) })),
      )
      .route(
        "/v1",
        signedInArea(dependencies.signIn).put(
          "/items/:item",
          serveJson(named.tagItem, {
            path: { item: "item" },
            respond: (c, tagged) => c.json(tagged, 200),
          }),
        ),
      ),
  );

  const { send, signedIn } = requestsTo(labels, idp);

  it("keeps each field, its type and whether it is needed", async () => {
    const document = await readPublished(labels);

    const bodyOf = (name: string) =>
      operationOf(document, name).requestBody?.content["application/json"].schema;

    expect(bodyOf("add_label")).toMatchObject({
      required: ["text", "size"],
      properties: {
        text: { type: "string", maxLength: 9 },
        size: { type: "integer" },
        note: { type: "string", maxLength: 9 },
      },
    });
    expect(bodyOf("tag_item")).toMatchObject({
      required: ["size", "tag"],
      properties: {
        size: { type: "integer" },
        tag: { $ref: "#/components/schemas/tag_item.input.Tag" },
      },
    });
    expect(operationOf(document, "tag_item").parameters).toContainEqual({
      name: "item",
      in: "path",
      required: true,
      schema: { $ref: "#/components/schemas/tag_item.input.Tag" },
      "x-field": "item",
    });
    expect(document.components.schemas["tag_item.input.Tag"]).toEqual({
      type: "string",
      maxLength: 9,
    });
    expect(operationOf(document, "clear_items").responses["2XX"]).toMatchObject({
      content: { "application/json": { schema: { type: "null" } } },
    });
  });

  it("fits the real answers, also with two schemas of the same name", async () => {
    const post = (path: string, json: Readonly<Record<string, string | number | boolean>>) =>
      send(path, { method: "POST", json });

    const headers = await signedIn("ana", "token");
    const json = { size: 2, tag: "new" };

    const cases: ReadonlyArray<Case> = [
      ["add_label", 201, await post("/api/public/labels", { text: "a", size: 1 })],
      ["add_label", 422, await post("/api/public/labels", { text: "a" })],
      ["tag_item", 200, await send("/api/v1/items/a", { method: "PUT", json, headers })],
      ["clear_items", 204, await post("/api/public/clear", { all: true })],
    ];

    expect(await wrongOf(labels, cases)).toEqual([]);

    const document = await readPublished(labels);
    const swapped = Response.json({ one: { size: 1 }, other: { text: "a" } }, { status: 201 });

    expect(await misfits(document, "add_label", swapped)).not.toEqual([]);
  });
});
