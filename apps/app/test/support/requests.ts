import type { Hono } from "hono";

import type { HostEnv } from "../../hosting/host.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import type { SignIn } from "../../src/server/business/action/action.ts";
import { cookieJar } from "./cookies.ts";
import { jsonOf } from "./http.ts";
import { APP_ORIGIN, signToken, type testApp, testEnv } from "./server.ts";

export interface Sent {
  readonly method?: string;
  readonly json?: object;
  readonly form?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly env?: Partial<HostEnv>;
}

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

  // The ID that the app gave this user, by the name that the provider has for them.
  const idOf = async (user: string): Promise<string> => {
    const headers = { authorization: `Bearer ${await sign(user)}` };

    return (await jsonOf<{ userId: string }>(await send("/api/v1/me", { headers }))).userId;
  };

  // One new browser that goes through the whole sign-in. `answer` is where that ends.
  const signIn = async (user: string) => {
    const jar = cookieJar();

    jar.store(await send("/auth/login"));

    const login = await send("/auth/login", { headers: { cookie: jar.header() } });

    jar.store(login);

    const back = idp.approve(new URL(login.headers.get("location") ?? ""), user);

    const answer = await send(`${back.pathname}${back.search}`, {
      headers: { cookie: jar.header() },
    });

    jar.store(answer);

    return { answer, jar };
  };

  // The headers of a page in a browser, or of software, after a real sign-in or with a real token.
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

  return { send, signIn, signedIn, idOf };
};

export const codeOf = async (response: Response): Promise<string> => {
  const { type } = await jsonOf<{ type: string }>(response);

  return type.replace("https://errors.example.com/", "");
};
