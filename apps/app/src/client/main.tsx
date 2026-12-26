// client: the browser entry. One QueryClient, one router, one root.
import "./styles/global.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SIGN_IN } from "../../settings.ts";
import { createApi } from "./api.ts";
import { sendPageUser } from "./page-user.ts";
import { meQuery } from "./queries.ts";
import { createQueryClient } from "./query-client.ts";
import { createAppRouter } from "./router.tsx";
import { reportWebVitals } from "./telemetry.ts";

// Development only: StyleX serves its CSS from a virtual module with hot reload.
if (import.meta.env.DEV) {
  const link = document.createElement("link");

  link.rel = "stylesheet";
  link.href = "/virtual:stylex.css";
  // appendChild, not append: Workers types redefine Element.append for HTMLRewriter.
  document.head.appendChild(link);
  void import("virtual:stylex:runtime");
}

const queryClient = createQueryClient();

const api = createApi(
  "/api",
  sendPageUser(() => queryClient.getQueryData(meQuery(api).queryKey)?.userId),
);

const router = createAppRouter({ queryClient, api, hasSignIn: SIGN_IN !== null });
const container = document.querySelector("#root");

if (container === null) {
  throw new Error("index.html must contain #root");
}

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);

// Route patterns only, such as /_app/home. Never IDs or query strings.
reportWebVitals(() => router.state.matches.at(-1)?.routeId ?? "__root__");
