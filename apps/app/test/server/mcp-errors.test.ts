import { inspect } from "node:util";

import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { recordSpans } from "../contracts/tracing.ts";
import { boardsApp } from "../support/boards.ts";
import { TENANT } from "../support/calls.ts";
import { captureEvents } from "../support/logs.ts";
import { ERAS, mcpTo, readResult, tokenFor } from "../support/mcp.ts";
import { askIn } from "../support/purchases.ts";
import { codeOf, requestsTo } from "../support/requests.ts";
import { APP_ORIGIN, testApp } from "../support/server.ts";
import { newShop, STRIPE_ENV } from "../support/shop.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const SECRET = "password=hunter2";

const textOf = (spans: ReturnType<typeof recordSpans>["spans"]): string =>
  inspect(
    spans.map(({ name, attributes, status, events }) => ({ name, attributes, status, events })),
    { depth: 20, maxStringLength: null, maxArrayLength: null },
  );

const open = (renaming?: () => Effect.Effect<void>) => {
  const { spans, tracing } = recordSpans();
  const { dependencies, idp } = testApp();

  const { app, runs } = boardsApp(
    { ...dependencies, tracing },
    renaming === undefined ? {} : { renaming },
  );

  const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const events = captureEvents();

  const seen = () => `${events.text()} ${inspect(warned.mock.calls)} ${textOf(spans)}`;

  return { ...mcpTo(requestsTo(app, idp).send), spans, events, seen, warned, runs };
};

it.each(ERAS)(
  "answers a crash with a plain 500 for a client of %s, and logs it once",
  async (era) => {
    const { call, events, seen } = open(() => Effect.die(new TypeError(SECRET)));
    const headers = await tokenFor("olga", APP_ORIGIN);
    const response = await call("rename_board", { tenantId: TENANT, name: "a" }, { headers, era });
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toMatchObject({ code: "internal", traceId: expect.any(String) });
    expect(`${text} ${seen()}`).not.toContain("hunter2");
    expect(events.last()).toMatchObject({
      status: 500,
      action: "rename_board",
      error_name: "TypeError",
    });
  },
);

it("says which door and which action it was, and nothing that the caller sent", async () => {
  const { call, post, events, seen, spans, warned } = open();
  const mark = `kite-${crypto.randomUUID().slice(0, 8)}`;
  const key = crypto.randomUUID();
  const headers = await tokenFor("olga", APP_ORIGIN, { client_id: "https://agents.example/kite" });
  const input = { tenantId: TENANT, name: mark, idempotencyKey: key };

  expect((await call("rename_board", input, { headers })).status).toBe(200);
  expect(events.last()).toMatchObject({
    route: "/mcp",
    mcp_method: "tools/call",
    action: "rename_board",
    auth_method: "token",
    agent_client: expect.stringMatching(/^[\da-f]{32}$/u),
  });

  await call("rename_board", { ...input, [mark]: mark }, { headers });
  expect(events.last()).toMatchObject({ status: 200, error_type: "invalid-input" });
  await call(mark, {}, { headers });
  expect(events.last()).toMatchObject({ status: 200, mcp_code: -32_602 });
  await call("make_result", {}, { headers: { ...headers, "mcp-name": mark } });
  expect(events.last()).toMatchObject({ status: 400, mcp_error: "Error", mcp_code: -32_020 });
  await post(mark, {}, { headers });
  expect(events.last()).toMatchObject({ status: 404, mcp_method: "other" });

  const outsider = await tokenFor("zoe", APP_ORIGIN);

  await call("rename_board", input, { headers: outsider });
  expect(events.last()).toMatchObject({ access_denied: "not-found" });

  const first = spans.find(({ name }) => name === "rename_board");

  expect(Object.fromEntries(first?.attributes ?? [])).toEqual({
    "action.name": "rename_board",
    "action.door": "mcp",
    "action.by": "software",
    "action.outcome": "ok",
  });

  // The SDK writes no line of its own.
  expect(warned).not.toHaveBeenCalled();

  const token = headers.authorization.slice("Bearer ".length);

  expect(
    [mark, key, "agents.example", token, ...token.split(".")].filter((text) =>
      seen().includes(text),
    ),
  ).toEqual([]);
});

it("answers a call that uses a key at work with how long to wait", async () => {
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();

  const { call } = open(() =>
    Effect.promise(async () => {
      started.resolve();
      await held.promise;
    }),
  );

  const headers = await tokenFor("olga", APP_ORIGIN);
  const input = { tenantId: TENANT, name: "a", idempotencyKey: crypto.randomUUID() };
  const first = call("rename_board", input, { headers });

  await started.promise;

  const second = await readResult(await call("rename_board", input, { headers }));

  held.resolve();
  expect(second).toMatchObject({
    isError: true,
    value: { code: "idempotency-key-in-use", retryAfterSeconds: expect.any(Number) },
  });
  expect(await readResult(await first)).toMatchObject({ isError: false, value: { name: "a" } });
});

it.each(ERAS)(
  "says where to pay as an answer to a client of %s, and sells once it is paid",
  async (era) => {
    const { spans, tracing } = recordSpans();
    const { send, stripe, buy } = newShop({ tracing });
    const { call } = mcpTo(send);
    const headers = await tokenFor("ana", APP_ORIGIN);
    const events = captureEvents();
    const idempotencyKey = crypto.randomUUID();

    const purchase = async () =>
      readResult(
        await call(
          "buy_result",
          { text: "hello", idempotencyKey },
          // A good token does not pay for anything.
          { era, env: STRIPE_ENV, headers },
        ),
      );

    const unpaid = await purchase();
    const [session] = stripe.sessions.values();
    const payAt = expect.stringContaining(`/${session?.id}`);
    const answer = { status: 402, code: "payment-required", payment: { pay: "checkout", payAt } };

    expect(unpaid).toEqual({ status: 200, isError: false, value: answer, structured: answer });
    expect(JSON.stringify(unpaid)).not.toContain(session?.client_reference_id);
    expect(events.last()).toMatchObject({ status: 200, error_type: "payment-required" });

    // The same order over HTTP.
    expect((await askIn(await buy(idempotencyKey))).payAt).toBe(unpaid.value.payment.payAt);
    stripe.pay(unpaid.value.payment.payAt);

    const sold = { id: session?.client_reference_id, receipt: null };

    expect(await purchase()).toEqual({
      status: 200,
      isError: false,
      value: sold,
      structured: sold,
    });
    expect(stripe.sessions.size).toBe(1);
    expect(spans.map(({ name }) => name)).toContain("buy_result");
    expect(`${events.text()} ${textOf(spans)}`).not.toContain(unpaid.value.payment.payAt);
  },
);

it("asks a caller with no token to pass the check against bots, and no agent with one", async () => {
  const { send, stripe } = newShop({ botCheck: () => Promise.resolve(false) });
  const { call } = mcpTo(send);

  const codeFor = async (headers: Readonly<Record<string, string>>) => {
    const input = { text: "hello", idempotencyKey: crypto.randomUUID() };

    const { value } = await readResult(
      await call("buy_result", input, { headers, env: STRIPE_ENV }),
    );

    return value.code;
  };

  expect(await codeFor({})).toBe("bot-check-failed");
  expect(stripe.sessions.size).toBe(0);
  expect(await codeFor(await tokenFor("ana", APP_ORIGIN))).toBe("payment-required");
});

it("counts no call when the limit is reached, with the answer of the API", async () => {
  const { call, runs } = open();
  const input = { text: "a", idempotencyKey: crypto.randomUUID() };
  const env = { API_LIMITER: { limit: () => Promise.resolve({ success: false }) } };
  const response = await call("make_result", input, { env });

  expect([response.status, response.headers.get("retry-after"), await codeOf(response)]).toEqual([
    429,
    "60",
    "rate-limited",
  ]);
  expect(runs.make).toBe(0);
});
