// UI test harness. The real app: router, query cache, typed client. The client's fetch goes
// to the real server app in process, with in-memory stores. So a UI test also proves the
// UI and the API agree.
//
// Rendering uses createRoot and act directly, so the tests need no extra library.
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { createApi } from "../../src/client/api.ts";
import { createPageUser } from "../../src/client/page-user.ts";
import { createQueryClient } from "../../src/client/query-client.ts";
import { createAppRouter } from "../../src/client/router.tsx";
import { LanguageProvider } from "../../src/client/ui/language-provider.tsx";
import { loadCatalog } from "../../src/language/language.ts";
import { createApp } from "../../src/server/app/app.ts";
import { signToken, testDependencies, testEnv } from "../support/server.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The API answers 503 while `down` is true. Retries are off, so the error shows at once.
export interface Outage {
  down: boolean;
  says?: string;
}

// Signed in as `user` with a Bearer token, or signed out with null.
export const renderApp = async (
  path: string,
  user: string | null,
  outage?: Outage,
  hasSignIn = true,
) => {
  const catalog = await loadCatalog("en");
  const server = createApp(testDependencies());
  const authorization = user === null ? null : `Bearer ${await signToken(user)}`;

  const api = createApi("http://localhost/api", (input, init) => {
    const headers = new Headers(init?.headers);

    if (authorization !== null) {
      headers.set("authorization", authorization);
    }

    if (outage?.down === true) {
      return Promise.resolve(
        new Response(outage.says ?? null, {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      );
    }

    return Promise.resolve(server.request(input, { ...init, headers }, testEnv()));
  });

  const queryClient = createQueryClient();

  if (outage !== undefined) {
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    });
  }

  const history = createMemoryHistory({ initialEntries: [path] });

  const router = createAppRouter(
    { queryClient, api, pageUser: createPageUser(), hasSignIn },
    history,
  );

  const container = document.createElement("div");

  document.body.appendChild(container);

  const root = createRoot(container);

  await act(async () => {
    root.render(
      <LanguageProvider first={catalog}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </LanguageProvider>,
    );
  });

  return {
    container,
    router,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
};

// Waits until the check passes, letting React and pending requests settle between tries.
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
