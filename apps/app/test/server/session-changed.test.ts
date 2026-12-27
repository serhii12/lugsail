import { environmentManager } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createApi, type Fetcher } from "../../src/client/api.ts";
import { createPageUser } from "../../src/client/page-user.ts";
import { createQueryClient } from "../../src/client/query-client.ts";
import { createAppRouter } from "../../src/client/router.tsx";
import { codeOf, setup } from "../support/boards-client.ts";
import { TENANT } from "../support/calls.ts";

const board = `/api/v1/tenants/${TENANT}/board`;

afterEach(() => {
  vi.useRealTimers();
});

// The router, queries and fetch of the real page, with the cookie that the browser has right now.
const openPage = async (user: string) => {
  const { send, signedIn, idOf, runs } = setup();
  const browser = { session: await signedIn(user, "session") };
  const pageUser = createPageUser();

  const fetcher: Fetcher = (input, init) => {
    const { "x-page-user": _set, ...session } = browser.session;
    const { pathname } = new URL(new Request(input).url);

    return send(pathname, {
      method: init?.method ?? "GET",
      headers: { ...Object.fromEntries(new Headers(init?.headers)), ...session },
      ...(init?.method === "PUT" && { json: { name: "New" } }),
    });
  };

  const queryClient = createQueryClient();
  const api = createApi("http://localhost/api", pageUser.send(fetcher));

  const router = createAppRouter(
    { queryClient, api, pageUser, hasSignIn: true },
    createMemoryHistory({ initialEntries: ["/home"] }),
  );

  await router.load();

  return {
    runs,
    idOf,
    queryClient,
    pageUser,
    write: () => pageUser.send(fetcher)(`http://localhost${board}`, { method: "PUT" }),
    askAgain: () => router.invalidate(),
    signInElsewhere: async (other: string) => {
      browser.session = await signedIn(other, "session");
    },
  };
};

describe("a page of one user with the session of another", () => {
  it("may not write, also long after it asked who is signed in", async () => {
    // Without this, the query cache keeps everything, as it does on a server.
    environmentManager.setIsServer(() => false);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.now() });

    const page = await openPage("olga");

    expect((await page.write()).status).toBe(200);

    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(page.queryClient.getQueryCache().getAll()).toEqual([]);
    expect((await page.write()).status).toBe(200);

    await page.signInElsewhere("adam");
    expect(page.pageUser.hasChanged()).toBe(false);
    await page.askAgain();
    expect(page.pageUser.hasChanged()).toBe(true);

    const known = JSON.stringify(
      page.queryClient
        .getQueryCache()
        .getAll()
        .map(({ state }) => state.data),
    );

    expect(known).not.toContain(await page.idOf("adam"));
    expect(known).not.toContain("adam");

    const refused = await page.write();

    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("session-changed");
    expect(page.runs.rename).toBe(2);
  });

  it("may not read as the new user either", async () => {
    const { send, signedIn, idOf } = setup();
    const [olga, adam] = [await idOf("olga"), await idOf("adam")];
    const headers = { ...(await signedIn("adam", "session")), "x-page-user": olga };

    expect(adam).not.toBe(olga);

    const refused = await send("/api/v1/boards", { headers });

    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("session-changed");
  });

  it("learns it from a write that is refused", async () => {
    const page = await openPage("olga");

    await page.signInElsewhere("adam");
    await page.write();

    expect(page.pageUser.hasChanged()).toBe(true);
  });

  it("may not write when it does not say whose page it is, but may read", async () => {
    const { send, signedIn, runs } = setup();
    const { "x-page-user": _set, ...headers } = await signedIn("olga", "session");

    expect((await send(board, { method: "PUT", json: { name: "New" }, headers })).status).toBe(409);
    expect((await send("/api/v1/boards", { headers })).status).toBe(200);
    expect(runs.rename).toBe(0);
  });
});
