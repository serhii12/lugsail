import type { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { turnstile } from "../../src/server/app/bot-check.ts";
import type { FetchInit } from "../../src/server/app/oidc.ts";
import { boardsApp } from "../support/boards.ts";
import { SESSION } from "../support/cookies.ts";
import { captureEvents } from "../support/logs.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

const KEY = crypto.randomUUID();

const setup = (answer: (init: FetchInit) => Promise<Response>) => {
  const asked: Array<{ readonly url: string; readonly init: FetchInit }> = [];

  const botCheck = turnstile((url, init) => {
    asked.push({ url, init });

    return answer(init);
  });

  const { app, runs } = boardsApp({ ...testDependencies(), botCheck });

  const make = async (token: string | null, more: Readonly<Record<string, string>> = {}) => {
    const headers = new Headers({
      "content-type": "application/json",
      "idempotency-key": KEY,
      "x-test-address": "192.0.2.7",
      ...more,
    });

    if (token !== null) {
      headers.set("cf-turnstile-response", token);
    }

    return app.request(
      "/api/public/results",
      { method: "POST", headers, body: '{"text":"hello"}' },
      { ...testEnv(), TURNSTILE_SECRET_KEY: "turnstile-secret" },
    );
  };

  return { app, asked, make, runs };
};

const broken = () =>
  new Response(new ReadableStream({ start: (stream) => stream.error(new Error("cut")) }));

const says =
  (body: Schema.Json, status = 200) =>
  () =>
    Promise.resolve(Response.json(body, { status }));

const PASSED = {
  success: true,
  "error-codes": [],
  hostname: "localhost",
  action: "make_result",
};

const newKey = () => ({ "idempotency-key": crypto.randomUUID() });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the check against bots", () => {
  it("asks Cloudflare with the secret, the token and the IP, then runs the action", async () => {
    const { asked, make, runs } = setup(says(PASSED));

    expect((await make("a-token")).status).toBe(201);
    expect(runs.make).toBe(1);
    expect(asked[0]?.url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(await new Response(asked[0]?.init.body ?? null).json()).toEqual({
      secret: "turnstile-secret",
      response: "a-token",
      remoteip: "192.0.2.7",
    });
  });

  it("does not spend a second token on a retry with the same key", async () => {
    const { asked, make } = setup(says(PASSED));

    await make("a-token");
    expect((await make("a-token")).status).toBe(201);
    expect(asked).toHaveLength(1);
  });

  it.each([
    ["no token", null, says(PASSED), "missing"],
    ["a token that is too long", "a".repeat(2_049), says(PASSED), "missing"],
    [
      "a used token",
      "a-token",
      says({ success: false, "error-codes": ["timeout-or-duplicate"] }),
      "refused",
    ],
    [
      "a failure that calls itself passed",
      "a-token",
      says({ ...PASSED, success: false, "error-codes": ["passed"] }),
      "refused",
    ],
    [
      "a pass that also names an error",
      "a-token",
      says({ ...PASSED, "error-codes": ["invalid-input-secret"] }),
      "refused",
    ],
    ["a pass in an answer that failed", "a-token", says(PASSED, 503), "unreadable"],
    [
      "a token of another site",
      "a-token",
      says({ ...PASSED, hostname: "evil.example" }),
      "other-hostname",
    ],
    ["a token for another action", "a-token", says({ ...PASSED, action: "x" }), "other-action"],
    ["an answer that is no verdict", "a-token", says({ ok: true }), "unreadable"],
    ["no answer", "a-token", () => Promise.reject(new Error("offline")), "unreachable"],
    ["an answer that breaks off", "a-token", () => Promise.resolve(broken()), "unreachable"],
  ])("refuses %s, runs nothing and logs why", async (_case, token, answer, verdict) => {
    const { make, runs } = setup(answer);
    const events = captureEvents();
    const response = await make(token);

    expect(response.status).toBe(403);
    expect(await response.text()).toContain("bot-check-failed");
    expect(runs.make).toBe(0);
    expect(events.last()).toMatchObject({
      bot_check: verdict,
      access_denied: "bot-check-failed",
    });
    expect(events.text()).not.toMatch(/turnstile-secret|a-token/u);
  });

  it("logs the code that Cloudflare gives, which tells a wrong secret from a used token", async () => {
    const { make } = setup(says({ success: false, "error-codes": ["invalid-input-secret"] }));
    const events = captureEvents();

    await make("a-token");

    expect(events.last()).toMatchObject({ bot_check_error: "invalid-input-secret" });
  });

  it("passes an answer with no list of errors", async () => {
    const { "error-codes": _none, ...passed } = PASSED;

    expect((await setup(says(passed)).make("a-token")).status).toBe(201);
  });

  it("gives up on Cloudflare before the request ends", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());

    const { make, runs } = setup((init) =>
      init.signal?.aborted === true ? Promise.reject(new Error("too late")) : says(PASSED)(),
    );

    const events = captureEvents();

    expect((await make("a-token")).status).toBe(403);
    expect(runs.make).toBe(0);
    expect(events.last()).toMatchObject({ bot_check: "unreachable" });
  });

  // Pages of the site send no token. Software has a user behind it, who can be stopped.
  it("spares software with a good token, and nobody else", async () => {
    const { make, asked } = setup(says({ ...PASSED, success: false }));
    const software = { ...newKey(), authorization: `Bearer ${await signToken("ana")}` };
    const badToken = { ...newKey(), authorization: "Bearer nonsense" };
    const browser = { ...newKey(), cookie: `${SESSION}=any` };

    expect((await make("a-token", software)).status).toBe(201);
    expect(asked).toEqual([]);

    const others = [
      await make("a-token"),
      await make("a-token", badToken),
      await make("a-token", browser),
    ];

    expect(others.map(({ status }) => status)).toEqual([403, 403, 403]);
  });

  it("is not asked for an action that costs nothing", async () => {
    const { app, asked } = setup(says(PASSED));

    await app.request(`/api/public/result?id=${"a".repeat(43)}`, {}, testEnv());

    expect(asked).toEqual([]);
  });
});
