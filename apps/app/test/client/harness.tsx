import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { Schema } from "effect";
import { act, Fragment, type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { createApi, type Fetcher } from "../../src/client/api.ts";
import { createPageUser } from "../../src/client/page-user.ts";
import { createQueryClient } from "../../src/client/query-client.ts";
import { createAppRouter } from "../../src/client/router.tsx";
import { LanguageProvider } from "../../src/client/ui/language-provider.tsx";
import { loadCatalog } from "../../src/language/language.ts";
import { createApp } from "../../src/server/app/app.ts";
import { Principal } from "../../src/server/business/auth/auth.ts";
import { assertStatus, jsonOf } from "../support/http.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

export interface Outage {
  down: boolean;
  says?: string;
  signedOut?: boolean;
  // An answer that the server gave now reaches the page only after this.
  late?: Promise<void> | undefined;
}

// One component on its own, with what main.tsx puts around the app.
export const renderPart = async (
  part: ReactNode,
  queryClient = createQueryClient(),
  isStrict = false,
) => {
  // Around everything: further in, React does not run the effects of the first render twice.
  const Mode = isStrict ? StrictMode : Fragment;
  const catalog = await loadCatalog("en");
  const container = document.createElement("div");

  document.body.appendChild(container);

  const root = createRoot(container);

  await act(async () => {
    root.render(
      <Mode>
        <LanguageProvider first={catalog}>
          <QueryClientProvider client={queryClient}>{part}</QueryClientProvider>
        </LanguageProvider>
      </Mode>,
    );
  });

  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
};

export const renderApp = async (
  path: string,
  user: string | null,
  outage?: Outage,
  hasSignIn = true,
) => {
  const server = createApp(testDependencies());
  const authorization = user === null ? null : `Bearer ${await signToken(user)}`;

  const pageUser = createPageUser();

  const fetcher: Fetcher = async (input, init) => {
    const headers = new Headers(init?.headers);
    const late = outage?.late;

    if (authorization !== null && outage?.signedOut !== true) {
      headers.set("authorization", authorization);
    }

    if (outage?.down === true) {
      return new Response(outage.says ?? null, {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }

    const response = await server.request(input, { ...init, headers }, testEnv());

    await late;

    return response;
  };

  const api = createApi("http://localhost/api", pageUser.send(fetcher));

  const queryClient = createQueryClient();

  if (outage !== undefined) {
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    });
  }

  const history = createMemoryHistory({ initialEntries: [path] });

  const router = createAppRouter({ queryClient, api, pageUser, hasSignIn }, history);

  const view = await renderPart(<RouterProvider router={router} />, queryClient);

  const me = async (): Promise<string> => {
    const headers = { authorization: authorization ?? "" };
    const response = await server.request("/api/v1/me", { headers }, testEnv());

    assertStatus(response, 200);

    return Schema.decodeUnknownSync(Principal)(await jsonOf(response)).userId;
  };

  return { ...view, router, userId: user === null ? "" : await me() };
};

export const eventually = async (check: () => void, timeoutMs = 3_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  const attempt = async (): Promise<void> => {
    try {
      check();
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }

      await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

      await attempt();
    }
  };

  return attempt();
};
