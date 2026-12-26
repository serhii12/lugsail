import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { Fetcher } from "../../src/server/app/oidc.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { cookieJar, SESSION } from "../support/cookies.ts";
import { requestsTo } from "../support/requests.ts";
import { testApp } from "../support/server.ts";

const ROUNDS = 20;

// Holds each exchange of a code until two are there, so that both callbacks end together.
const inPairs = (fetcher: Fetcher): Fetcher => {
  let first: (() => void) | undefined;

  return async (url, init) => {
    if (url.endsWith("/token")) {
      await new Promise<void>((resolve) => {
        if (first === undefined) {
          first = resolve;
        } else {
          first();
          first = undefined;
          resolve();
        }
      });
    }

    return fetcher(url, init);
  };
};

const openBrowser = (services: ServicesFactory) => {
  const { dependencies, idp } = testApp(undefined, inPairs);
  const { send } = requestsTo(createApp({ ...dependencies, services }), idp);
  const jar = cookieJar();

  // Sent now, with the cookies of now. The browser gets the answer later.
  const start = () => send("/auth/login", { headers: { cookie: jar.header() } });

  const comeBack = (login: Response) => {
    const back = idp.approve(new URL(login.headers.get("location") ?? ""), "ana");

    return send(`${back.pathname}${back.search}`, { headers: { cookie: jar.header() } });
  };

  const signOut = () =>
    send("/auth/logout", {
      method: "POST",
      headers: {
        cookie: jar.header(),
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
      },
      form: "page-user=ana",
    });

  const statusOf = async (response: Response) => {
    const token = response.headers.getSetCookie().find((cookie) => cookie.startsWith(SESSION));

    return (await send("/api/v1/me", { headers: { cookie: token?.split(";")[0] ?? "" } })).status;
  };

  return { jar, start, comeBack, signOut, statusOf };
};

type Browser = ReturnType<typeof openBrowser>;

const startsInTurn = async ({ jar, start, comeBack }: Browser) => {
  const logins = [await start(), await start()] as const;

  logins.forEach(jar.store);

  return Promise.all(logins.map(comeBack));
};

// The answer to the second start arrives when the first callback is already on its way.
const startsOverlap = async ({ jar, start, comeBack }: Browser) => {
  const [first, second] = await Promise.all([start(), start()]);

  jar.store(first);

  const callback = comeBack(first);

  jar.store(second);

  return Promise.all([callback, comeBack(second)]);
};

const runRound = async (services: ServicesFactory, race: typeof startsInTurn) => {
  const browser = openBrowser(services);
  const callbacks = await race(browser);
  const signedIn = await Promise.all(callbacks.map(browser.statusOf));

  callbacks.forEach(browser.jar.store);
  await browser.signOut();

  return {
    pages: callbacks.map(({ headers }) => headers.get("location")),
    signedIn: signedIn.toSorted((a, b) => a - b),
    signedOut: await Promise.all(callbacks.map(browser.statusOf)),
  };
};

// Every adapter runs these same tests, on its real database.
export const signInRaceContract = (services: () => ServicesFactory) =>
  describe("two sign-ins that end at the same moment in one browser", () => {
    it.each([
      ["both starts were answered", startsInTurn],
      ["the starts overlap in a new browser", startsOverlap],
    ])(
      "leave one session, and none after sign-out, when %s",
      async (_case, race) => {
        const rounds = await Promise.all(
          Array.from({ length: ROUNDS }, () => runRound(services(), race)),
        );

        expect(rounds).toEqual(
          Array.from({ length: ROUNDS }, () => ({
            pages: ["/", "/"],
            signedIn: [200, 401],
            signedOut: [401, 401],
          })),
        );
      },
      60_000,
    );
  });
