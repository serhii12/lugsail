import { createBrowserHistory, createRouter, type RouterHistory } from "@tanstack/react-router";

import { meQuery } from "./queries.ts";
import type { RouterContext } from "./routes/__root.tsx";
import { routeTree } from "./routeTree.gen.ts";
import { PageUserGate } from "./ui/page-user-gate.tsx";

export const createAppRouter = (
  context: RouterContext,
  history: RouterHistory = createBrowserHistory(),
) => {
  const router = createRouter({
    routeTree,
    context,
    history,
    defaultPreload: "intent",
    defaultPreloadDelay: 50,
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
    InnerWrap: ({ children }) => (
      <PageUserGate pageUser={context.pageUser}>{children}</PageUserGate>
    ),
  });

  context.pageUser.whenSignedOut(() => {
    // Only when there is something to drop, or the answer to the next question would start it again.
    if (context.queryClient.getQueryData(meQuery(context.api).queryKey) !== undefined) {
      // Also drops the answers that are still on their way.
      context.queryClient.clear();
      void router.invalidate();
    }
  });

  return router;
};

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
