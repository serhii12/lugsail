import { Effect, Layer, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/server/app/app.ts";
import type { Fetcher } from "../../src/server/app/oidc.ts";
import type { ServicesFactory } from "../../src/server/app/services.ts";
import { IdentityStore, type SessionStore } from "../../src/server/business/auth/auth.ts";
import { authLayer } from "../../src/server/business/auth/internal/service.ts";
import { cookieJar, SESSION } from "../support/cookies.ts";
import { jsonOf, redirectOf } from "../support/http.ts";
import { captureEvents } from "../support/logs.ts";
import { requestsTo } from "../support/requests.ts";
import { signToken, testApp } from "../support/server.ts";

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
  const { send, idOf } = requestsTo(createApp({ ...dependencies, services }), idp);
  const jar = cookieJar();

  // Sent now, with the cookies of now. The browser gets the answer later.
  const start = () => send("/auth/login", { headers: { cookie: jar.header() } });

  const comeBack = async (login: Response) => {
    const back = idp.approve(await redirectOf(login), "ana");

    return send(`${back.pathname}${back.search}`, { headers: { cookie: jar.header() } });
  };

  const signOut = async () =>
    send("/auth/logout", {
      method: "POST",
      headers: {
        cookie: jar.header(),
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
      },
      form: `page-user=${await idOf("ana")}`,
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

export interface RacedDatabase {
  readonly services: ServicesFactory;
  // The stores under `Auth` of these services.
  readonly authStores: Layer.Layer<IdentityStore | SessionStore>;
}

// The same database, but nobody goes on until this many calls found no user. So all of them miss, and
// all of them then make one.
const missTogether = ({ services, authStores }: RacedDatabase, calls: number): ServicesFactory => {
  const allMissed = Promise.withResolvers<void>();
  let missed = 0;

  const held = Layer.effect(IdentityStore)(
    IdentityStore.use(({ find, make }) =>
      Effect.succeed({
        make,
        find: (identity) =>
          Effect.tap(find(identity), (found) => {
            if (Option.isSome(found)) {
              return Effect.void;
            }

            missed += 1;

            if (missed === calls) {
              allMissed.resolve();
            }

            return Effect.promise(() => allMissed.promise);
          }),
      }),
    ),
  );

  const auth = authLayer.pipe(
    Layer.provide(Layer.merge(authStores, held.pipe(Layer.provide(authStores)))),
  );

  return (env) => Layer.merge(services(env), auth);
};

const firstCalls = async (database: RacedDatabase) => {
  const { dependencies, idp } = testApp(undefined, inPairs);
  const services = missTogether(database, 4);
  const { send, signIn, whoIs } = requestsTo(createApp({ ...dependencies, services }), idp);

  const subject = `person|${crypto.randomUUID()}`;
  const byToken = { authorization: `Bearer ${await signToken(subject)}` };

  const [one, two, ...ids] = await Promise.all([
    signIn(subject),
    signIn(subject),
    whoIs(byToken),
    whoIs(byToken),
  ]);

  ids.push(await whoIs({ cookie: one.jar.header() }), await whoIs({ cookie: two.jar.header() }));

  const { tenants } = await jsonOf<{ tenants: ReadonlyArray<object> }>(
    await send("/api/v1/tenants", { headers: byToken }),
  );

  return { ids: ids.filter((id) => id === ids[0]).length, tenants: tenants.length };
};

// Many requests run at once, so a failure alone does not say which one the server could not answer, or
// why. The log does.
const withServerErrors = async <A>(rounds: () => Promise<A>): Promise<A> => {
  const events = captureEvents();

  try {
    return await rounds();
  } catch (error) {
    const lines = events.text().split("\n");
    const failed = lines.filter((line) => /"(?:error_name|auth_error)"/u.test(line));

    throw new Error(`${String(error)}\n${failed.join("\n")}`, { cause: error });
  }
};

// Every adapter runs these same tests, on its real database.
export const signInRaceContract = (database: () => RacedDatabase) => {
  describe("two sign-ins that end at the same moment in one browser", () => {
    it.each([
      ["both starts were answered", startsInTurn],
      ["the starts overlap in a new browser", startsOverlap],
    ])(
      "leave one session, and none after sign-out, when %s",
      async (_case, race) => {
        const rounds = await withServerErrors(() =>
          Promise.all(Array.from({ length: ROUNDS }, () => runRound(database().services, race))),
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

  it("make one user with one workspace, when the first sign-ins and token calls come at once", async () => {
    const rounds = await withServerErrors(() =>
      Promise.all(Array.from({ length: ROUNDS }, () => firstCalls(database()))),
    );

    expect(rounds).toEqual(Array.from({ length: ROUNDS }, () => ({ ids: 4, tenants: 1 })));
  }, 60_000);
};
