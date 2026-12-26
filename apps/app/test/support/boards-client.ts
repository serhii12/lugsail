import type { SignIn } from "../../src/server/business/action/action.ts";
import { boardsApp, type Plans } from "./boards.ts";
import { cookieJar } from "./cookies.ts";
import { APP_ORIGIN, signToken, testApp, testEnv } from "./server.ts";

export interface Sent {
  readonly method?: string;
  readonly json?: object;
  readonly headers?: Readonly<Record<string, string>>;
  readonly env?: Partial<Env>;
}

export const setup = (plans?: Plans) => {
  const { dependencies, idp } = testApp();
  const boards = boardsApp(dependencies, plans);

  const send = async (path: string, { method = "GET", json, headers = {}, env = {} }: Sent = {}) =>
    boards.app.request(
      new URL(path, APP_ORIGIN).href,
      {
        method,
        headers: { ...(json && { "content-type": "application/json" }), ...headers },
        body: json === undefined ? null : JSON.stringify(json),
      },
      { ...testEnv(), ...env },
    );

  // The headers of a page in a browser, or of software, after a real sign-in or with a real token.
  const signedIn = async (user: string, how: SignIn): Promise<Record<string, string>> => {
    if (how === "token") {
      return { authorization: `Bearer ${await signToken(user)}` };
    }

    const jar = cookieJar();

    jar.store(await send("/auth/login"));

    const login = await send("/auth/login", { headers: { cookie: jar.header() } });

    jar.store(login);

    const back = idp.approve(new URL(login.headers.get("location") ?? ""), user);

    jar.store(await send(`${back.pathname}${back.search}`, { headers: { cookie: jar.header() } }));

    return { cookie: jar.header(), "sec-fetch-site": "same-origin", "x-page-user": user };
  };

  return { ...boards, send, signedIn };
};

export const codeOf = async (response: Response): Promise<string> => {
  const { type } = await response.json<{ type: string }>();

  return type.replace("https://errors.example.com/", "");
};
