// app: the HTTP application.
//
// One server serves one origin. The host serves the files of the build itself, so the app sees only
// SERVER_PATHS of hosting/host.ts.
//
// /auth/* is browser sign-in (OIDC). /api/v1/* accepts a Bearer token or the session cookie.
// /api/public/* needs no account. It ignores the cookie and a bad token.
//
// Every request goes through shell.ts, outermost first: wide event (request ID + one log line),
// security headers, no-store caching, services and the request deadline, body size cap. Unknown
// routes are 404. Unhandled errors are a generic 500, logged once with the request ID.
import { Hono } from "hono";
import type { ApplyGlobalResponse } from "hono/client";

import type { HostEnv } from "../../../hosting/host.ts";
import { publicArea, signedInArea } from "./areas.ts";
import type { AppEnv } from "./env.ts";
import type { PaymentProblem, ProblemBody } from "./problem.ts";
import { eventRoutes } from "./routes/events.ts";
import { healthRoutes } from "./routes/health.ts";
import { jobRoutes } from "./routes/jobs.ts";
import { meRoutes } from "./routes/me.ts";
import { orderRoutes } from "./routes/orders.ts";
import { sessionRoutes } from "./routes/sessions.ts";
import { tenantRoutes } from "./routes/tenants.ts";
import { type AppDependencies, createShell } from "./shell.ts";

export type { AppDependencies };

const noTenants: typeof tenantRoutes = new Hono<AppEnv>();
const noSessions: typeof sessionRoutes = new Hono<AppEnv>();

// The typed API. Every handler is chained, so the route tree is one type: AppType.
const createApi = (dependencies: AppDependencies) =>
  new Hono<AppEnv>()
    .route("/health", healthRoutes(dependencies))
    .route("/events", eventRoutes)
    .route(
      "/public",
      publicArea(dependencies.signIn).route("/jobs", jobRoutes).route("/orders", orderRoutes),
    )
    .route(
      "/v1",
      signedInArea(dependencies.signIn)
        .route("/me", meRoutes)
        .route("/sessions", dependencies.signIn === null ? noSessions : sessionRoutes)
        .route("/tenants", dependencies.signIn === null ? noTenants : tenantRoutes),
    );

// Responses that come from middleware, notFound and onError. Hono cannot infer these
// per route, so they are declared once for every route.
type GlobalProblems = {
  400: { json: ProblemBody };
  401: { json: ProblemBody };
  402: { json: PaymentProblem };
  403: { json: ProblemBody };
  404: { json: ProblemBody };
  409: { json: ProblemBody };
  413: { json: ProblemBody };
  429: { json: ProblemBody };
  500: { json: ProblemBody };
};

// The client imports this type only (`import type`). No server code reaches the browser.
export type AppType = ApplyGlobalResponse<ReturnType<typeof createApi>, GlobalProblems>;

export const createApp = <E extends HostEnv = HostEnv>(
  dependencies: AppDependencies<E>,
): Hono<AppEnv> => createShell(dependencies, createApi(dependencies));
