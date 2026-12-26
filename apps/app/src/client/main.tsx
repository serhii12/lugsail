// client: the browser entry. One QueryClient, one router, one root.
import "./styles/global.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SIGN_IN } from "../../settings.ts";
import { loadCatalog, pickLanguage } from "../language/language.ts";
import { createApi } from "./api.ts";
import { showLanguage, wantedLanguages } from "./language.ts";
import { createPageUser } from "./page-user.ts";
import { createQueryClient } from "./query-client.ts";
import { createAppRouter } from "./router.tsx";
import { reportEvent, reportWebVitals } from "./telemetry.ts";
import { LanguageProvider } from "./ui/language-provider.tsx";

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

const pageUser = createPageUser();
const api = createApi("/api", pageUser.send(fetch));
const router = createAppRouter({ queryClient, api, pageUser, hasSignIn: SIGN_IN !== null });

const container = document.querySelector("#root");

if (container === null) {
  throw new Error("app-shell.html must contain #root");
}

// Before the first paint, so the page never shows another language first.
const first = await loadCatalog(pickLanguage(wantedLanguages()));

showLanguage(first);

// Route patterns only, such as /_app/home. Never IDs or query strings.
const currentRoute = () => router.state.matches.at(-1)?.routeId ?? "__root__";

// After a redirect, so that it names the page that the reader sees.
router.subscribe("onResolved", ({ pathChanged }) => {
  if (pathChanged) {
    reportEvent("page_viewed", currentRoute());
  }
});

createRoot(container).render(
  <StrictMode>
    <LanguageProvider first={first}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </LanguageProvider>
  </StrictMode>,
);

reportWebVitals(currentRoute);
