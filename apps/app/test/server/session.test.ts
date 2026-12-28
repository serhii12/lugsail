// Browser sign-in, end to end in process: the app, the real OIDC client, a fake IdP.
// Covers the attacks the design exists to stop: login CSRF, callback replay, open
// redirects, cross-site writes with a session cookie, and use after logout.
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import { cookieJar, setCookieFor, LOGIN, SESSION } from "../support/cookies.ts";
import { requestsTo } from "../support/requests.ts";
import { APP_ORIGIN, testApp, testEnv } from "../support/server.ts";

const HOUR = 60 * 60 * 1_000;

afterEach(() => {
  vi.useRealTimers();
});

const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };

// The sign-out form of a page that was loaded for this user.
const signOutFrom = (user?: string): RequestInit => ({
  method: "POST",
  headers: SAME_ORIGIN,
  body: new URLSearchParams(user === undefined ? {} : { "page-user": user }),
});

const browser = () => {
  const { dependencies, idp } = testApp();
  const app = createApp(dependencies);
  const jar = cookieJar();
  const { idOf } = requestsTo(app, idp);

  const visit = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    const cookies = jar.header();

    // A test can send its own cookie header, for example to replay an old cookie.
    if (cookies !== "" && !headers.has("cookie")) {
      headers.set("cookie", cookies);
    }

    const response = await app.request(
      new URL(path, APP_ORIGIN).href,
      { ...init, headers },
      testEnv(),
    );

    jar.store(response);

    return response;
  };

  // The user signs in at the IdP and the IdP sends the browser back.
  const signIn = async (subject: string, returnTo = "/home") => {
    const login = await visit(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
    const back = idp.approve(new URL(login.headers.get("location") ?? ""), subject);

    return visit(`${back.pathname}${back.search}`);
  };

  // A tab that is at the IdP. It comes back when the user is done there.
  const openTab = async (returnTo: string) => {
    const login = await visit(`/auth/login?returnTo=${returnTo}`);

    return async (subject: string) => {
      const back = idp.approve(new URL(login.headers.get("location") ?? ""), subject);
      const callback = await visit(`${back.pathname}${back.search}`);

      return callback.headers.get("location");
    };
  };

  return { app, idp, jar, idOf, visit, signIn, openTab };
};

describe("sign-in redirect", () => {
  it("sends the browser to the IdP with PKCE S256, state and nonce", async () => {
    const { visit } = browser();
    const response = await visit("/auth/login");
    const location = new URL(response.headers.get("location") ?? "");

    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe("https://idp.test/authorize");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("redirect_uri")).toBe(`${APP_ORIGIN}/auth/callback`);
    expect(location.searchParams.get("state")).toHaveLength(43);
    expect(location.searchParams.get("nonce")).toHaveLength(43);
  });

  it("binds the login to this browser with a __Host- cookie", async () => {
    const { visit } = browser();
    const cookie = setCookieFor(await visit("/auth/login"), LOGIN);

    expect(cookie).toMatch(/HttpOnly/u);
    expect(cookie).toMatch(/Secure/u);
    expect(cookie).toMatch(/SameSite=Lax/u);
    expect(cookie).toMatch(/Path=\//u);
    expect(cookie).not.toMatch(/Domain=/iu);
  });
});

describe("a start of a sign-in", () => {
  it.each(["image", "iframe", "empty"])("is refused inside another page (%s)", async (dest) => {
    const { visit, jar } = browser();
    const response = await visit("/auth/login", { headers: { "sec-fetch-dest": dest } });

    expect(response.status).toBe(403);
    expect(jar.header()).toBe("");
  });

  it("works from a link on another site", async () => {
    const response = await browser().visit("/auth/login", {
      headers: { "sec-fetch-dest": "document", "sec-fetch-site": "cross-site" },
    });

    expect(response.status).toBe(302);
  });
});

// Hono reads these names, and throws when it has to write them.
describe("a cookie name that this app never makes", () => {
  it.each([
    [
      "/auth/login",
      Array.from({ length: 10 }, (_, index) => `${LOGIN}_@${index}=1`).join("; "),
      /^https:\/\/idp\.test\//u,
    ],
    ["/auth/callback?state=@", `${LOGIN}_@=1`, /^\/signin\?error=failed$/u],
  ])("does not break %s", async (path, cookie, location) => {
    const response = await browser().visit(path, { headers: { cookie } });

    expect(response.headers.get("location")).toMatch(location);
  });
});

describe("callback", () => {
  it("starts a session and returns to the page the user asked for", async () => {
    const { visit, signIn, idOf } = browser();
    const callback = await signIn("ana", "/home");

    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("/home");
    expect(setCookieFor(callback, SESSION)).toMatch(/HttpOnly; Secure; SameSite=Lax/u);

    const me = await visit("/api/v1/me");

    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      userId: await idOf("ana"),
      agent: null,
    });
  });

  it("refuses a callback from a browser that did not start the login (login CSRF)", async () => {
    const attacker = browser();
    const victim = browser();
    const login = await attacker.visit("/auth/login");
    const back = attacker.idp.approve(new URL(login.headers.get("location") ?? ""), "mallory");

    // The victim follows the attacker's callback link. It has no matching login cookie.
    const response = await victim.visit(`${back.pathname}${back.search}`);

    expect(response.headers.get("location")).toBe("/signin?error=failed");
    expect(victim.jar.has(SESSION)).toBe(false);
  });

  it("refuses a replayed callback", async () => {
    const { visit, idp, jar } = browser();
    const login = await visit("/auth/login");
    const back = idp.approve(new URL(login.headers.get("location") ?? ""), "ana");
    const cookie = jar.header();
    const callback = await visit(`${back.pathname}${back.search}`);

    // The browser forgets the attempt. A copy of its cookies does not help either.
    expect(jar.header()).not.toContain(LOGIN);
    expect(callback.headers.get("location")).toBe("/");

    const replay = await visit(`${back.pathname}${back.search}`, { headers: { cookie } });

    expect(replay.headers.get("location")).toBe("/signin?error=expired");
  });

  // Without the ID, sign-out could not find the other sessions of this browser.
  it("refuses a browser that lost its ID", async () => {
    const { visit, idp } = browser();
    const login = await visit("/auth/login");
    const back = idp.approve(new URL(login.headers.get("location") ?? ""), "ana");

    const callback = await visit(`${back.pathname}${back.search}`, {
      headers: { cookie: setCookieFor(login, LOGIN).split(";")[0] ?? "" },
    });

    expect(callback.headers.get("location")).toBe("/signin?error=failed");
    expect(setCookieFor(callback, SESSION)).toBe("");
  });

  it("refuses a code that the IdP rejects", async () => {
    const { visit } = browser();
    const login = await visit("/auth/login");
    const state = new URL(login.headers.get("location") ?? "").searchParams.get("state") ?? "";

    const response = await visit(
      `/auth/callback?code=forged&state=${state}&iss=${encodeURIComponent("https://idp.test/")}`,
    );

    expect(response.headers.get("location")).toBe("/signin?error=failed");
  });

  // %j prints control characters as escapes.
  it.each([
    "//evil.example",
    "/\\evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "/home\u0000evil",
    "/home\u001bevil",
    "/home\u007fevil",
    "/home\u0085evil",
  ])("never redirects off this origin or to a broken path (returnTo=%j)", async (returnTo) => {
    const { signIn } = browser();
    const callback = await signIn("ana", returnTo);

    expect(callback.headers.get("location")).toBe("/");
  });
});

describe("sign-in in two tabs", () => {
  it.each([
    ["older", 0, 1],
    ["newer", 1, 0],
  ] as const)("finishes both when the %s one comes back first", async (_first, first, last) => {
    const { visit, openTab, idOf } = browser();
    const tabs = [await openTab("/one"), await openTab("/two")] as const;
    const pages = ["/one", "/two"] as const;

    expect(await tabs[first]("ana")).toBe(pages[first]);
    expect(await tabs[last]("ana")).toBe(pages[last]);
    expect(await (await visit("/api/v1/me")).json()).toEqual({
      userId: await idOf("ana"),
      agent: null,
    });
  });

  it("is not stopped by a callback that this browser never asked for", async () => {
    const { visit, openTab } = browser();
    const finish = await openTab("/one");

    await visit("/auth/callback?code=x&state=forged");

    expect(await finish("ana")).toBe("/one");
  });

  // Browsers keep about 50 cookies for a site, and may drop the session when there are more.
  it("forgets the oldest ones that nobody finished, so at most ten stay", async () => {
    const { visit } = browser();
    const names = Array.from({ length: 12 }, (_, i) => `${LOGIN}_${String(i).padStart(43, "a")}`);
    const open = names.map((name, index) => `${name}=${index}`);
    const login = await visit("/auth/login", { headers: { cookie: open.join("; ") } });
    const forgotten = login.headers.getSetCookie().filter((cookie) => /max-age=0/iu.test(cookie));

    expect(new Set(forgotten.map((cookie) => cookie.split("=")[0]))).toEqual(
      new Set(names.slice(0, 3)),
    );
  });
});

describe("a second sign-in", () => {
  it("ends the session this browser had before", async () => {
    const { visit, signIn, jar, idOf } = browser();

    await signIn("ana");

    const before = jar.header();

    await signIn("raj");

    expect((await visit("/api/v1/me", { headers: { cookie: before } })).status).toBe(401);
    expect(await (await visit("/api/v1/me")).json()).toEqual({
      userId: await idOf("raj"),
      agent: null,
    });
  });
});

describe("session cookie on the API", () => {
  // No route under /api/v1 writes yet. The check runs before routing, so a write that passes
  // it reaches the 404 for an unknown route, and a refused one stops at 403.
  it("lets a same-origin write through", async () => {
    const { visit, signIn, idOf } = browser();

    await signIn("ana");

    const response = await visit("/api/v1/me", {
      method: "POST",
      headers: { ...SAME_ORIGIN, "x-page-user": await idOf("ana") },
    });

    expect(response.status).toBe(404);
  });

  it.each([
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: "https://evil.example" },
    {},
  ])("refuses a cross-site write with the cookie (%o)", async (headers) => {
    const { visit, signIn } = browser();

    await signIn("ana");

    const response = await visit("/api/v1/me", { method: "POST", headers: new Headers(headers) });

    expect(response.status).toBe(403);
  });

  it("does not extend the session for a refused cross-site write", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });

    const { visit, signIn } = browser();

    await signIn("ana");

    // Seven hours in, another site sends a write. Two hours later the session is nine hours
    // idle, one more than the limit.
    vi.setSystemTime(7 * HOUR);

    const refused = await visit("/api/v1/me", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });

    vi.setSystemTime(9 * HOUR);

    expect(refused.status).toBe(403);
    expect((await visit("/api/v1/me")).status).toBe(401);
  });

  it("ends the session on logout, server side", async () => {
    const { visit, signIn, jar, idOf } = browser();

    await signIn("ana");

    const cookieBeforeLogout = jar.header();
    const logout = await visit("/auth/logout", signOutFrom(await idOf("ana")));

    expect(logout.status).toBe(303);
    expect(logout.headers.get("clear-site-data")).toBe('"storage"');

    // A stolen copy of the old cookie is now worthless.
    const reuse = await visit("/api/v1/me", { headers: { cookie: cookieBeforeLogout } });

    expect(reuse.status).toBe(401);
  });

  it("leaves a sign-in that is open in another tab", async () => {
    const { visit, signIn, openTab, jar, idOf } = browser();

    await signIn("ana");

    const finish = await openTab("/one");

    await visit("/auth/logout", signOutFrom(await idOf("ana")));
    expect(jar.has(SESSION)).toBe(false);
    expect(await finish("ana")).toBe("/one");
  });

  it.each([["raj"], [undefined]])(
    "leaves the session alone for a page of %s, and says so",
    async (user) => {
      const { visit, signIn, jar, idOf } = browser();

      await signIn("ana");

      const before = jar.header();

      const response = await visit(
        "/auth/logout",
        signOutFrom(user === undefined ? user : await idOf(user)),
      );

      expect(response.headers.get("location")).toBe("/signin?error=session-changed");
      expect(response.headers.get("clear-site-data")).toBeNull();
      expect(jar.header()).toBe(before);
      expect((await visit("/api/v1/me")).status).toBe(200);
    },
  );

  it("refuses a cross-site logout", async () => {
    const { visit, signIn } = browser();

    await signIn("ana");

    const response = await visit("/auth/logout", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });

    expect(response.status).toBe(403);
    expect((await visit("/api/v1/me")).status).toBe(200);
  });
});
