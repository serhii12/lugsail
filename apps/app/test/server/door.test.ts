import { hc, type InferRequestType } from "hono/client";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";

import type { RateLimiter } from "../../hosting/host.ts";
import { codeOf, type Sent, setup } from "../support/boards-client.ts";
import type { BoardsApi } from "../support/boards.ts";
import { TENANT } from "../support/calls.ts";
import { SESSION } from "../support/cookies.ts";
import { jsonOf } from "../support/http.ts";
import { assertStatus } from "../support/http.ts";
import { captureEvents } from "../support/logs.ts";
import { APP_ORIGIN, deny, testEnv } from "../support/server.ts";

const OTHER_TENANT = "0b6b3c1e-1f7e-4a55-8a53-1d6f3b1c2e4f";
const KEY = crypto.randomUUID();

const make = (key: string | null, text = "hello"): Sent => ({
  method: "POST",
  json: { text },
  headers: key === null ? {} : { "idempotency-key": key },
});

afterEach(() => {
  vi.restoreAllMocks();
});

const board = `/api/v1/tenants/${TENANT}/board`;

const CALLS = {
  "make a result": ["/api/public/results", make(KEY)],
  "list boards": ["/api/v1/boards", {}],
  "rename the board": [board, { method: "PUT", json: { name: "New" } }],
  "delete the board": [`${board}/delete`, { method: "POST", json: {} }],
} as const satisfies Record<string, readonly [string, Sent]>;

// make a result, list boards, rename the board, delete the board
const TABLE = [
  ["nobody", null, "session", [201, 401, 401, 401]],
  ["someone outside the tenant", "zoe", "session", [201, 200, 404, 404]],
  ["software of someone outside the tenant", "zoe", "token", [201, 200, 404, 404]],
  ["a member", "mia", "session", [201, 200, 403, 403]],
  ["an admin", "adam", "session", [201, 200, 200, 403]],
  ["the owner", "olga", "session", [201, 200, 200, 204]],
  ["software of the owner", "olga", "token", [201, 200, 200, 403]],
] as const;

describe("who may do what over HTTP", () => {
  it.each(TABLE)("%s", async (_who, user, how, expected) => {
    const { send, signedIn } = setup();
    const credentials = user === null ? {} : await signedIn(user, how);

    const responses = await Promise.all(
      Object.values(CALLS).map(([path, sent]: readonly [string, Sent]) =>
        send(path, { ...sent, headers: { ...sent.headers, ...credentials } }),
      ),
    );

    expect(responses.map(({ status }) => status)).toEqual(expected);
  });

  it("tells software to ask a person, also when it claims to be a browser", async () => {
    const { send, signedIn } = setup();
    const software = await signedIn("olga", "token");
    const [path, sent] = CALLS["delete the board"];

    const response = await send(path, {
      ...sent,
      headers: {
        ...software,
        "sec-fetch-site": "same-origin",
        origin: APP_ORIGIN,
        "signed-in-with": "session",
        cookie: (await signedIn("olga", "session"))["cookie"] ?? "",
      },
    });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("needs-confirmation");
  });

  it("never falls back to the cookie when the token is bad", async () => {
    const { send, signedIn } = setup();
    const { cookie = "" } = await signedIn("olga", "session");
    const headers = { cookie, "sec-fetch-site": "same-origin", authorization: "Bearer nonsense" };

    expect((await send("/api/v1/me", { headers: { cookie } })).status).toBe(200);
    expect((await send("/api/v1/me", { headers })).status).toBe(401);
  });

  it("gives a stranger's tenant, a missing one and a malformed ID the same 404", async () => {
    const { send, signedIn } = setup();
    const headers = await signedIn("zoe", "token");

    const answers = await Promise.all(
      [TENANT, OTHER_TENANT, "not-an-id"].map(async (tenant) => {
        const response = await send(`/api/v1/tenants/${tenant}/board`, {
          method: "PUT",
          json: { name: 1 },
          headers,
        });

        const { traceId: _traceId, ...body } = await jsonOf<{ traceId: string }>(response);

        return { status: response.status, body };
      }),
    );

    expect(answers[0]).toMatchObject({ status: 404 });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it("logs a denied caller in a field of its own, and a missing thing without it", async () => {
    const { send, signedIn } = setup();
    const headers = await signedIn("zoe", "token");
    const events = captureEvents();

    await send(board, { method: "PUT", json: { name: "New" }, headers });
    expect(events.last()).toMatchObject({
      status: 404,
      action: "rename_board",
      access_denied: "not-found",
    });

    await send(`/api/public/result?id=${"a".repeat(43)}`);
    expect(events.last()).toMatchObject({ status: 404, action: "read_result" });
    expect(events.last()).not.toHaveProperty("access_denied");
  });
});

describe("a public result", () => {
  it("runs once for the same request twice with one key", async () => {
    const { send, runs } = setup();

    const [first, second] = [
      await send("/api/public/results", make(KEY)),
      await send("/api/public/results", make(KEY)),
    ];

    const body = await first.json();

    expect(body).toEqual({ id: expect.stringMatching(/^[\w-]{43}$/u), text: "hello" });
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual(body);
    expect(runs.make).toBe(1);
  });

  it("gives two people with different keys their own results", async () => {
    const { send, runs } = setup();
    const first = await (await send("/api/public/results", make(KEY))).text();
    const second = await (await send("/api/public/results", make(crypto.randomUUID()))).text();

    expect(second).not.toBe(first);
    expect(runs.make).toBe(2);
  });

  it.each([
    [null, "hello", 400, "idempotency-key-required"],
    ["order-1", "hello", 400, "idempotency-key-required"],
    [crypto.randomUUID(), "hello", 201, null],
    [KEY, "other", 422, "idempotency-key-reused"],
  ] as const)("answers the key %s with the text %s with %i", async (key, text, status, code) => {
    const { send } = setup();

    await send("/api/public/results", make(KEY));

    const response = await send("/api/public/results", make(key, text));

    expect(response.status).toBe(status);
    expect(code === null ? null : await codeOf(response)).toBe(code);
  });

  it("never sends a column that the action does not name", async () => {
    const { send, results } = setup();
    const made = await send("/api/public/results", make(KEY));
    const { id } = await jsonOf<{ id: string }>(made.clone());
    const read = await send(`/api/public/result?id=${id}`);

    expect(results.get(id)?.ip).toBe("secret-column");
    expect(await made.text()).not.toContain("secret-column");
    expect(await read.json()).toEqual({ id, text: "hello" });
  });

  it("is read with no account, is never stored and sends no referrer", async () => {
    const { send } = setup();
    const { id } = await jsonOf<{ id: string }>(await send("/api/public/results", make(KEY)));
    const read = await send(`/api/public/result?id=${id}`);

    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(read.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("is read fresh each time, also when the reader sends a key", async () => {
    const { send, results } = setup();
    const made = await send("/api/public/results", make(KEY));
    const { id } = await jsonOf<{ id: string }>(made);
    const read = () => send(`/api/public/result?id=${id}`, { headers: { "idempotency-key": KEY } });

    expect((await read()).status).toBe(200);
    results.delete(id);
    expect((await read()).status).toBe(404);
  });

  it("gives a malformed ID and one that nobody made the same 404", async () => {
    const { send } = setup();

    const answers = await Promise.all(
      ["short", "a".repeat(43), "a".repeat(200), "a%00b"].map(async (id) => {
        const response = await send(`/api/public/result?id=${id}`);
        const { traceId: _traceId, ...body } = await jsonOf<{ traceId: string }>(response);

        return { status: response.status, cache: response.headers.get("cache-control"), body };
      }),
    );

    expect(answers[0]).toMatchObject({ status: 404, cache: "no-store", body: { errors: null } });
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
  });

  it("takes the ID from the query string, whatever the body says", async () => {
    const { send } = setup();

    const post = async (sent: Sent) =>
      jsonOf<{ id: string }>(await send("/api/public/results", sent));

    const [mine, other] = [await post(make(KEY)), await post(make(crypto.randomUUID()))];

    const label = (query: string) =>
      send(`/api/public/result/label${query}`, {
        method: "POST",
        json: { id: other.id, text: "new" },
      });

    expect(await (await label(`?id=${mine.id}`)).json()).toEqual({ id: mine.id, text: "new" });
    expect((await label("?id=short")).status).toBe(404);
    expect((await label("")).status).toBe(404);
  });

  it("works with an expired session, a bad token and a request from another site", async () => {
    const { send } = setup();

    const responses = await Promise.all(
      [
        { cookie: `${SESSION}=expired` },
        { authorization: "Bearer nonsense" },
        { "sec-fetch-site": "cross-site" },
      ].map((headers) => {
        const sent = make(crypto.randomUUID());

        return send("/api/public/results", { ...sent, headers: { ...sent.headers, ...headers } });
      }),
    );

    expect(responses.map(({ status }) => status)).toEqual([201, 201, 201]);
  });

  it("is limited by IP, also for someone signed in", async () => {
    const { send, signedIn } = setup();
    const keys: string[] = [];

    const limiter: RateLimiter = {
      limit: ({ key }) => {
        keys.push(key);

        return deny.limit({ key });
      },
    };

    const response = await send("/api/public/results", {
      ...make(KEY),
      headers: { ...(await signedIn("olga", "token")), "x-test-address": "192.0.2.7" },
      env: { API_LIMITER: limiter },
    });

    expect(response.status).toBe(429);
    expect(keys).toEqual(["public:192.0.2.7"]);
  });
});

describe("the body of an action", () => {
  it.each([
    ["an unknown field", { name: "New", role: "owner" }, "role"],
    ["a wrong field", { name: 1 }, "name"],
    ["a field named like a part of the path", { name: "New", tenantId: OTHER_TENANT }, "tenantId"],
  ])("with %s gets a 422 that names it", async (_case, json, field) => {
    const { send, signedIn } = setup();

    const response = await send(board, {
      method: "PUT",
      json,
      headers: await signedIn("olga", "token"),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ errors: [{ field }] });
  });

  it("must be empty for an action with no input", async () => {
    const { send, signedIn } = setup();

    const response = await send(`${board}/delete`, {
      method: "POST",
      json: { force: true },
      headers: await signedIn("olga", "session"),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ errors: [{ field: "force" }] });
  });

  it("gets a 422, not a crash, when it is nested without end", async () => {
    const { app } = setup();

    const response = await app.request(
      "/api/public/results",
      {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": KEY },
        body: `{"text":${"[".repeat(30_000)}${"]".repeat(30_000)}}`,
      },
      testEnv(),
    );

    expect(response.status).toBe(422);
  });

  it("gets a 409 for a refusal of the action itself, with its code", async () => {
    const { send, signedIn } = setup();

    const response = await send(board, {
      method: "PUT",
      json: { name: "taken" },
      headers: await signedIn("olga", "token"),
    });

    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("name-taken");
  });
});

describe("the typed client", () => {
  it("knows the input, the answer and the refusals of an action", async () => {
    const { app } = setup();

    const client = hc<BoardsApi>("http://localhost/api", {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input, init, testEnv()),
      headers: { "idempotency-key": KEY },
    });

    const response = await client.public.results.$post({ json: { text: "hello" } });

    assertStatus(response, 201);

    const made = await response.json();

    expectTypeOf(made.text).toEqualTypeOf<string>();
    expect(made.text).toBe("hello");

    // The ID is in the query string, so the body has only the text.
    const label = client.public.result.label.$post;

    expectTypeOf<InferRequestType<typeof label>["json"]>().toEqualTypeOf<{
      readonly text: string;
    }>();

    const labelled = await label(
      { query: { id: made.id }, json: { text: "new" } },
      { headers: { "idempotency-key": crypto.randomUUID() } },
    );

    expect(labelled.status).toBe(200);

    const read = await client.public.result.$get({ query: { id: made.id } });

    expect(await read.json()).toEqual({ id: made.id, text: "new" });

    // @ts-expect-error The query string must have the ID.
    expect((await client.public.result.$get({ query: {} })).status).toBe(404);

    // @ts-expect-error The text of the action is a string.
    const refused = await client.public.results.$post({ json: { text: 1 } });

    assertStatus(refused, 422);
    expectTypeOf((await refused.json()).traceId).toEqualTypeOf<string>();
  });
});
