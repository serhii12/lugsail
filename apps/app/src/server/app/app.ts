// app: the HTTP application and its middleware order.
//
// One Worker serves one origin. Static assets (the client build) are served by Cloudflare
// before the Worker runs. The Worker only sees /api/*, /auth/* and /assets/*
// (see cloudflare.config.ts).
//
// /auth/* is browser sign-in (OIDC). /api/* accepts a Bearer token or the session cookie.
//
// Global, outermost first: wide event (request ID + one log line), security headers,
// no-store caching, body size cap. Under /api: health (public), then /api/v1 behind
// authenticate and a per-caller rate limit. Unknown routes are 404. Unhandled errors are a
// generic 500, logged once with the request ID.
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ApplyGlobalResponse } from "hono/client";
import { secureHeaders } from "hono/secure-headers";

import type { AppEnv } from "./env.ts";
import { authenticate, type KeyResolver } from "./middleware/authenticate.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { wideEvent } from "./middleware/wide-event.ts";
import { envIdentityProvider, type IdentityProvider } from "./oidc.ts";
import { problem, type ProblemBody, problems } from "./problem.ts";
import { authRoutes } from "./routes/auth.ts";
import { eventRoutes } from "./routes/events.ts";
import { healthRoutes } from "./routes/health.ts";
import { meRoutes } from "./routes/me.ts";
import { type LayerFactory, liveLayers } from "./run-effect.ts";

export interface AppDependencies {
  readonly resolveKey: KeyResolver;
  readonly layers?: LayerFactory;
  readonly identityProvider?: (env: Env) => IdentityProvider;
}

const MAX_BODY_BYTES = 64 * 1024;

// The typed API. Every handler is chained, so the route tree is one type: AppType.
const createApi = (dependencies: AppDependencies) => {
  const layers = dependencies.layers ?? liveLayers;

  const v1 = new Hono<AppEnv>()
    // First, per IP: a request with a bad token or cookie still costs a check, so it counts.
    .use(rateLimit("ip", (env) => env.IP_LIMITER))
    .use(authenticate(dependencies.resolveKey, layers))
    .use(rateLimit("api", (env) => env.API_LIMITER))
    .route("/me", meRoutes);

  return new Hono<AppEnv>()
    .route("/health", healthRoutes)
    .route("/events", eventRoutes)
    .route("/v1", v1);
};

// Responses that come from middleware, notFound and onError. Hono cannot infer these
// per route, so they are declared once for every route.
type GlobalProblems = {
  400: { json: ProblemBody };
  401: { json: ProblemBody };
  403: { json: ProblemBody };
  404: { json: ProblemBody };
  409: { json: ProblemBody };
  413: { json: ProblemBody };
  429: { json: ProblemBody };
  500: { json: ProblemBody };
};

// The client imports this type only (`import type`). No server code reaches the browser.
export type AppType = ApplyGlobalResponse<ReturnType<typeof createApi>, GlobalProblems>;

export const createApp = (dependencies: AppDependencies): Hono<AppEnv> => {
  const app = new Hono<AppEnv>();

  app.use(wideEvent());

  // A missing hashed file must be a 404. The SPA fallback would answer with index.html, and a
  // tab still open from the last deploy would then run HTML as a script. Registered before
  // the no-store middleware.
  //
  // Cloudflare does not apply _headers rules to responses from Worker code. This route runs
  // in the Worker (runWorkerFirst), so it sets the asset headers itself.
  app.get("/assets/*", async (c) => {
    const asset = await c.env.ASSETS.fetch(c.req.raw);

    if (asset.headers.get("content-type")?.startsWith("text/html") === true) {
      return problems.notFound(c);
    }

    const response = new Response(asset.body, asset);

    response.headers.set("Cache-Control", "public, max-age=31536000, immutable");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Cross-Origin-Resource-Policy", "same-origin");

    return response;
  });

  // The Worker answers with JSON only, never HTML, so its CSP allows nothing. The SPA's
  // policy lives in public/_headers.
  app.use(
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      // Two years. Hono's default is 180 days.
      strictTransportSecurity: "max-age=63072000; includeSubDomains",
    }),
  );
  app.use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });
  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        problem(c, { status: 413, type: "body-too-large", title: "The body is too large" }),
    }),
  );

  app.route("/api", createApi(dependencies));
  app.use(
    "/auth/*",
    rateLimit("auth", (env) => env.AUTH_LIMITER),
  );
  app.route(
    "/auth",
    authRoutes(
      dependencies.layers ?? liveLayers,
      dependencies.identityProvider ?? envIdentityProvider,
    ),
  );

  app.notFound((c) => problems.notFound(c));
  app.onError((error, c) => {
    // The error goes on the request's wide event: one log line per request, with the
    // request ID. The client never sees the detail.
    c.var.event.set("error_type", "internal");
    c.var.event.set("error_name", error.name);
    c.var.event.set("error_message", error.message.slice(0, 500));

    return problems.internal(c);
  });

  return app;
};
