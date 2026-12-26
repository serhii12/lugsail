// client: the router. Intent preloading: hovering or focusing a link for 50 ms starts its
// loader, so most navigations find their data already cached. TanStack Query owns the
// cache, so the router keeps no copy of its own (preload stale time 0).
import { createBrowserHistory, createRouter, type RouterHistory } from "@tanstack/react-router";

import type { RouterContext } from "./routes/__root.tsx";
import { routeTree } from "./routeTree.gen.ts";
import { PageUserGate } from "./ui/page-user-gate.tsx";

// Tests pass a memory history. The app uses the browser's.
export const createAppRouter = (
  context: RouterContext,
  history: RouterHistory = createBrowserHistory(),
) =>
  createRouter({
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

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
