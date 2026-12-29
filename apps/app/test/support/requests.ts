import { Schema } from "effect";
import type { Hono } from "hono";

import type { HostEnv } from "../../hosting/host.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { Principal } from "../../src/server/business/auth/auth.ts";
import type { UserId } from "../../src/server/foundation/ids.ts";
import { cookieJar } from "./cookies.ts";
import { assertStatus, jsonOf, redirectOf } from "./http.ts";
import { APP_ORIGIN, signToken, type testApp, testEnv } from "./server.ts";

// A session is a person in a browser. A token is software, whoever owns it.
export type SignIn = "session" | "token";

export interface Sent {
  readonly method?: string;
  readonly json?: object;
  readonly form?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly env?: Partial<HostEnv>;
}

const decodeMe = Schema.decodeUnknownSync(Principal);

export const requestsTo = (
  app: Hono<AppEnv>,
  idp: ReturnType<typeof testApp>["idp"],
  settings: Partial<HostEnv> = {},
  sign: (user: string) => Promise<string> = signToken,
) => {
  const send = async (
    path: string,
    { method = "GET", json, form, headers = {}, env = {} }: Sent = {},
  ) =>
    app.request(
      new URL(path, APP_ORIGIN).href,
      {
        method,
        headers: { ...(json && { "content-type": "application/json" }), ...headers },
        body: json === undefined ? (form ?? null) : JSON.stringify(json),
      },
      { ...testEnv(), ...settings, ...env },
    );

  const whoIs = async (headers: Readonly<Record<string, string>>): Promise<UserId> => {
    const response = await send("/api/v1/me", { headers });

    assertStatus(response, 200);

    return decodeMe(await jsonOf(response)).userId;
  };

  const idOf = async (user: string): Promise<UserId> =>
    whoIs({ authorization: `Bearer ${await sign(user)}` });

  const signIn = async (user: string) => {
    const jar = cookieJar();

    jar.store(await send("/auth/login"));

    const login = await send("/auth/login", { headers: { cookie: jar.header() } });

    jar.store(login);

    const back = idp.approve(await redirectOf(login), user);

    const answer = await send(`${back.pathname}${back.search}`, {
      headers: { cookie: jar.header() },
    });

    jar.store(answer);

    return { answer, jar };
  };

  const signedIn = async (user: string, how: SignIn): Promise<Record<string, string>> => {
    if (how === "token") {
      return { authorization: `Bearer ${await sign(user)}` };
    }

    const { jar } = await signIn(user);

    return {
      cookie: jar.header(),
      "sec-fetch-site": "same-origin",
      "x-page-user": await idOf(user),
    };
  };

  return { send, signIn, signedIn, whoIs, idOf };
};

export const codeOf = async (response: Response): Promise<string> => {
  const { type } = await jsonOf<{ type: string }>(response);

  return new URL(type).hash.slice(1);
};
