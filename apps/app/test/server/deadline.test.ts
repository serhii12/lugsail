import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { LONGEST_REQUEST_MS } from "../../src/server/app/deadline.ts";
import type { Fetcher as IdpFetcher } from "../../src/server/app/oidc.ts";
import { CLAIM_LAPSE_MS } from "../../src/server/business/idempotency/idempotency.ts";
import { cookieJar, SESSION } from "../support/cookies.ts";
import { APP_ORIGIN, testApp, testDependencies, testEnv } from "../support/server.ts";

afterEach(() => {
  vi.useRealTimers();
});

// A browser whose sign-in provider is slow. `onCall` runs before each answer of the provider.
const browser = (onCall: (url: string, signal: AbortSignal | undefined) => Promise<void>) => {
  const { dependencies, idp } = testApp(
    undefined,
    (fetcher: IdpFetcher): IdpFetcher =>
      async (url, init) => {
        await onCall(new URL(url).pathname, init.signal);

        return fetcher(url, init);
      },
  );

  const app = createApp(dependencies);
  const jar = cookieJar();

  const visit = async (path: string) => {
    const headers = { cookie: jar.header() };
    const response = await app.request(new URL(path, APP_ORIGIN).href, { headers }, testEnv());

    jar.store(response);

    return response;
  };

  const callbackPath = async () => {
    const login = await visit("/auth/login");
    const back = idp.approve(new URL(login.headers.get("location") ?? ""), "ana");

    return `${back.pathname}${back.search}`;
  };

  return { jar, visit, callbackPath };
};

const jumpAt = (path: string) => (called: string) => {
  if (called === path) {
    vi.setSystemTime(31_000);
  }

  return Promise.resolve();
};

// Workers can drop the calls of a request whose caller went away. Its promises then never settle.
it("starts a sign-in while an earlier one waits for the provider for ever, and asks once more", async () => {
  let asked = 0;

  const { visit } = browser((path) => {
    asked += path === "/.well-known/openid-configuration" ? 1 : 0;

    return asked === 1 ? new Promise(() => {}) : Promise.resolve();
  });

  void visit("/auth/login");
  await vi.waitFor(() => expect(asked).toBe(1));

  expect((await visit("/auth/login")).status).toBe(302);
  expect((await visit("/auth/login")).status).toBe(302);
  expect(asked).toBe(2);
}, 2_000);

describe("the request deadline", () => {
  it("leaves time before another request may take over a claim", () => {
    expect(LONGEST_REQUEST_MS).toBeLessThan(CLAIM_LAPSE_MS);
  });

  it("covers the sign-in provider when a sign-in starts", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });

    const { visit } = browser(jumpAt("/.well-known/openid-configuration"));

    expect((await visit("/auth/login")).status).toBe(500);
  });

  it.each(["/token", "/jwks"])(
    "covers %s of the sign-in provider, and starts no session",
    async (path) => {
      vi.useFakeTimers({ toFake: ["Date"], now: 0 });

      const { jar, visit, callbackPath } = browser(jumpAt(path));

      expect((await visit(await callbackPath())).status).toBe(500);
      expect(jar.has(SESSION)).toBe(false);
    },
  );

  it.each([
    ["/.well-known/openid-configuration", "a sign-in starts"],
    ["/token", "a sign-in comes back"],
  ])("answers at 15 seconds when %s hangs as %s, and cancels the call", async (hanging, when) => {
    const called = Promise.withResolvers<AbortSignal | undefined>();

    const { visit, callbackPath } = browser((path, signal) => {
      if (path !== hanging) {
        return Promise.resolve();
      }

      called.resolve(signal);

      return new Promise(() => {});
    });

    const path = when === "a sign-in starts" ? "/auth/login" : await callbackPath();

    vi.useFakeTimers();

    const answered = vi.fn<(response: Response) => void>();
    const pending = visit(path).then(answered);
    const signal = await called.promise;

    await vi.advanceTimersByTimeAsync(14_999);
    expect(signal?.aborted).toBe(false);
    expect(answered).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(signal?.aborted).toBe(true);
    expect(answered.mock.lastCall?.[0].status).toBe(500);
  });

  it("covers a platform call that hangs, and the answer keeps the security headers", async () => {
    vi.useFakeTimers();

    const pending = createApp(testDependencies()).request(
      "/api/health/live",
      {},
      { ...testEnv(), IP_LIMITER: { limit: () => new Promise(() => {}) } },
    );

    const limited = createApp(testDependencies()).request(
      "/api/v1/me",
      {},
      { ...testEnv(), IP_LIMITER: { limit: () => new Promise(() => {}) } },
    );

    expect((await pending).status).toBe(200);
    await vi.advanceTimersByTimeAsync(15_000);

    const response = await limited;

    expect(response.status).toBe(500);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-request-id")).not.toBeNull();
  });
});
