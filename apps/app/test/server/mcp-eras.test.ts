import { describe, expect, it } from "vite-plus/test";

import { setup } from "../support/boards-client.ts";
import { jsonOf } from "../support/http.ts";
import { ERAS, mcpTo, messageOf, readResult, tokenFor } from "../support/mcp.ts";
import { codeOf } from "../support/requests.ts";
import { APP_ORIGIN } from "../support/server.ts";

const { send, runs } = setup();
const { call, post } = mcpTo(send);

interface Failed {
  readonly id: number | null;
  readonly error: { readonly code: number; readonly message: string; readonly data?: object };
}

const failureOf = async (response: Response) => {
  const { id, error } = await jsonOf<Failed>(response);

  return { status: response.status, id, ...error };
};

const make = (text = "hi") => ({ text, idempotencyKey: crypto.randomUUID() });

describe.each(ERAS)("a client of %s", (era) => {
  it("gets one JSON answer that is whole, with any text in it", async () => {
    const text = "a\u2028data: b\n\nc";
    const response = await call("make_result", make(text), { era });

    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await readResult(response)).toMatchObject({ value: { text }, structured: { text } });
  });

  it("finds no method that the door does not have, and no stream that stays open", async () => {
    const methods = ["subscriptions/listen", "events/stream", "resources/list", "x"];
    const answers = await Promise.all(methods.map((method) => post(method, {}, { era })));

    expect(await Promise.all(answers.map(failureOf))).toEqual(
      methods.map(() => ({
        status: 404,
        id: 1,
        code: -32_601,
        message: "The server does not have this method.",
      })),
    );
  });

  // The official client sends it when a person stops a call, or when the call takes too long.
  it("may say that it cancelled a call, and gets no message back", async () => {
    const { headers, json } = messageOf("notifications/cancelled", { requestId: 1 }, era);
    const { id: _id, ...notice } = json;
    const response = await send("/mcp", { method: "POST", json: notice, headers });

    expect([response.status, await response.text()]).toEqual([202, ""]);
  });

  it("finds no tool that is not there, and does not get its own words back", async () => {
    const response = await call("drop_everything", {}, { era });

    expect(await failureOf(response)).toEqual({
      status: 200,
      id: 1,
      code: -32_602,
      message: "The parameters are wrong. tools/list has each tool.",
    });
  });
});

it("starts with a client of 2025, and tells one of 2026 what it speaks", async () => {
  const params = {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "harbor", version: "1" },
  };

  const hello = await jsonOf<{ result: object }>(await post("initialize", params, { era: "2025" }));

  expect(hello.result).toMatchObject({
    protocolVersion: "2025-11-25",
    capabilities: { tools: {} },
    instructions: expect.stringContaining("idempotencyKey"),
  });

  const { headers } = messageOf("notifications/initialized", {}, "2025");
  const json = { jsonrpc: "2.0", method: "notifications/initialized" };
  const noted = await send("/mcp", { method: "POST", json, headers });

  expect([noted.status, await noted.text()]).toEqual([202, ""]);

  const found = await jsonOf<{ result: object }>(await post("server/discover"));

  expect(found.result).toMatchObject({ supportedVersions: ["2026-07-28"] });
});

it("names the versions that it speaks to a client of another one", async () => {
  const { headers, json } = messageOf("tools/list");
  const later = "2031-01-01";
  const text = JSON.stringify(json).replaceAll("2026-07-28", later);

  const response = await send("/mcp", {
    method: "POST",
    json: JSON.parse(text),
    headers: { ...headers, "mcp-protocol-version": later },
  });

  expect(await failureOf(response)).toMatchObject({
    status: 400,
    code: -32_022,
    data: { supported: ["2026-07-28"] },
  });
});

it("runs nothing when a header says something else than the body", async () => {
  const before = runs.make;

  const wrong = [{ "mcp-method": "tools/list" }, { "mcp-name": "read_result" }];

  const answers = await Promise.all(
    wrong.map((headers) => call("make_result", make(), { headers })),
  );

  expect(await Promise.all(answers.map(failureOf))).toEqual(
    wrong.map(() => ({
      status: 400,
      id: 1,
      code: -32_020,
      message: "The headers and the body do not say the same.",
    })),
  );

  // Not a 404 from the door, although it does not have the method of the body.
  const other = await post("subscriptions/listen", {}, { headers: { "mcp-method": "tools/list" } });

  expect(await failureOf(other)).toMatchObject({ status: 400, code: -32_020 });
  expect(runs.make).toBe(before);
});

it("takes one message at a time, and runs none of a list", async () => {
  const before = runs.make;

  const { headers, json } = messageOf(
    "tools/call",
    { name: "make_result", arguments: make() },
    "2025",
  );

  const response = await send("/mcp", { method: "POST", json: [json, json], headers });

  expect(await failureOf(response)).toMatchObject({ status: 400, id: null, code: -32_600 });
  expect(runs.make).toBe(before);
});

it.each(["https://quay.example", "null", `${APP_ORIGIN}0`])(
  "refuses a page of %s, also with a good call",
  async (origin) => {
    const before = runs.make;
    const response = await call("make_result", make(), { headers: { origin } });

    expect([response.status, await codeOf(response)]).toEqual([403, "forbidden"]);
    expect(runs.make).toBe(before);
    expect((await post("tools/list", {}, { headers: { origin: APP_ORIGIN } })).status).toBe(200);
  },
);

it("takes no query, no other body than JSON, and no body that is too large", async () => {
  const { headers, json } = messageOf("tools/list");
  const query = await send("/mcp?access_token=abc", { method: "POST", json, headers });
  const form = await send("/mcp", { method: "POST", form: "a=b", headers });
  const type = { "content-type": "application/json" };

  const broken = await send("/mcp", {
    method: "POST",
    form: "{",
    headers: { ...headers, ...type },
  });

  const large = await call("make_result", make("a".repeat(70_000)));

  expect([query, form, broken, large].map(({ status }) => status)).toEqual([422, 415, 400, 413]);
});

it("looks at the token before the message, so a bad one gets a 401 whatever comes with it", async () => {
  const { headers, json } = messageOf("subscriptions/listen");
  const type = { "content-type": "application/json" };

  const answersWith = async (token: Readonly<Record<string, string>>) => {
    const sent = { method: "POST", headers: { ...headers, ...type, ...token } };

    const answers = [
      await send("/mcp", { ...sent, json: [json, json] }),
      await send("/mcp", { ...sent, json }),
      await send("/mcp", { ...sent, form: "{" }),
    ];

    return answers.map(({ status }) => status);
  };

  expect(await answersWith({ authorization: "Bearer bad" })).toEqual([401, 401, 401]);
  expect(await answersWith(await tokenFor("ana", APP_ORIGIN))).toEqual([400, 404, 400]);
});

it.each(["GET", "DELETE"])(
  "answers %s with a 405, as there is no stream and no session",
  async (method) => {
    const response = await send("/mcp", { method });

    expect([response.status, response.headers.get("allow")]).toEqual([405, "POST"]);
  },
);
