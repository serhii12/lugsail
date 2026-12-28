import type { Layer } from "effect";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HonoBase } from "hono/hono-base";
import { secureHeaders } from "hono/secure-headers";
import type { Schema } from "hono/types";

import type { HostEnv } from "../../../hosting/host.ts";
import en from "../../../messages/en.json" with { type: "json" };
import { summarizeFailure } from "../foundation/failure.ts";
import type { HostTracing } from "../foundation/tracing.ts";
import type { BotCheck } from "./bot-check.ts";
import type { AppEnv } from "./env.ts";
import { type Manifest, manifestOf } from "./manifest.ts";
import { mcpDoor } from "./mcp.ts";
import type { KeyResolver } from "./middleware/authenticate.ts";
import { isMiddleware, middleware } from "./middleware/known.ts";
import { requestServices } from "./middleware/request-services.ts";
import { wideEvent } from "./middleware/wide-event.ts";
import type { IdentityProvider } from "./oidc.ts";
import { problem, problems } from "./problem.ts";
import { publishActions } from "./publish.ts";
import { authRoutes } from "./routes/auth.ts";
import type { AppServices, HostParts } from "./services.ts";
import { signInEnv, type SignInEnv } from "./sign-in-env.ts";

export interface SignInMethods {
  readonly resolveKey: KeyResolver;
  readonly identityProvider: (env: SignInEnv) => IdentityProvider;
}

// `E` is what this host gives the server. What takes it is a method, because the shell calls it with
// the env of the request, which it knows only as a HostEnv.
interface Wakes<E extends HostEnv> {
  wake(this: void, env: E, request: Pick<Context, "executionCtx">): void;
}

// Starts a run of the jobs that are due, and does not wait for it.
export type WakeJobs<E extends HostEnv = HostEnv> = Wakes<E>["wake"];

export interface AppDependencies<E extends HostEnv = HostEnv> extends HostParts {
  services(this: void, env: E): Layer.Layer<AppServices>;
  // Null for an app where nobody signs in.
  readonly signIn: SignInMethods | null;
  // Null when the check is off.
  readonly botCheck: BotCheck | null;
  // Null when only the schedule runs jobs.
  readonly wakeJobs: WakeJobs<E> | null;
  // Null when nothing collects traces.
  readonly tracing: HostTracing | null;
  // The address of whoever sent a request, from what the host knows and never from what a caller can
  // write. Undefined when the host does not know it.
  callerAddress(this: void, request: Request, env: E): string | undefined;
}

const MAX_BODY_BYTES = 64 * 1024;

// At start-up, not at the first request: an action that nobody can ever run is a mistake.
const refuseSignedInActions = ({ actions, pages }: Manifest): void => {
  const names = [...actions, ...pages].flatMap(({ name, allowed }) =>
    allowed === "anyone" ? [] : [name],
  );

  if (names.length > 0) {
    throw new Error(
      `Sign-in is off, but these actions need someone signed in: ${names.join(", ")}. Set SIGN_IN in settings.ts, or allow anyone.`,
    );
  }
};

// The ID in the address of such a page is all that it takes to read it. Traces and logs can
// keep the path of each request, and a host may be able to leave out only the query.
const refuseSecretsInPath = (pages: Pick<Hono<AppEnv>, "routes">): void => {
  for (const route of pages.routes) {
    if (!isMiddleware(route) && /[:*]/u.test(route.path)) {
      throw new Error(
        `The page ${route.path} takes a value from its path, which the traces keep. Take it from the query string: get("/", serve(action, { query: { id: String } })).`,
      );
    }
  }
};

// 304 means that the browser has the answer already, and that these headers count for it from now on.
const isFine = ({ ok, status }: Response): boolean => ok || status === 304;

const noStore = middleware(async (c, next) => {
  await next();

  if (!isFine(c.res) || !c.res.headers.has("Cache-Control")) {
    c.header("Cache-Control", "no-store");
  }
});

// A browser would keep a missing file for a year, because the platform gives a 404 the same cache
// header as the file. So this sets the header, and only on a file that is there.
const assetOr404 = async (c: Context<AppEnv>) => {
  const asset = await c.env.ASSETS.fetch(c.req.raw);

  if (asset.status === 404) {
    return problems.notFound(c);
  }

  const response = new Response(asset.body, asset);

  if (isFine(asset)) {
    response.headers.set("Cache-Control", "public, max-age=31536000, immutable");
  }

  return response;
};

const limitBody = middleware(
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => problem(c, { status: 413, code: "body-too-large" }),
  }),
);

const NO_CONTENT = "default-src 'none'; frame-ancestors 'none'";

// The API answers with data only, so its policy allows nothing. A page made here sets its own.
const strictPolicy = middleware(async (c, next) => {
  await next();

  if (!c.res.headers.has("Content-Security-Policy")) {
    c.header("Content-Security-Policy", NO_CONTENT);
  }
});

const answerFailure = (error: Error, c: Context<AppEnv>) => {
  const failure = summarizeFailure(error);

  c.var.event.set("error_name", failure.name);
  c.var.event.set("error_code", failure.code);
  c.var.event.set("error_stack", failure.stack);

  return problems.internal(c);
};

// Puts an API behind everything that each request goes through, and adds browser sign-in. `pages`
// holds the pages made from data, each group from `pagesAt`.
export const createShell = <
  S extends Schema,
  P extends Schema,
  Path extends string,
  E extends HostEnv = HostEnv,
>(
  dependencies: AppDependencies<E>,
  api: HonoBase<AppEnv, S>,
  pages?: HonoBase<AppEnv, P, Path>,
): Hono<AppEnv> => {
  const { services, signIn, botCheck, tracing, callerAddress }: AppDependencies = dependencies;
  const { email, payments, wakeJobs }: AppDependencies = dependencies;
  const app = new Hono<AppEnv>();

  app.use(wideEvent(tracing));

  app.use(strictPolicy);
  app.use(
    middleware(
      secureHeaders({
        // Two years. Hono's default is 180 days.
        strictTransportSecurity: "max-age=63072000; includeSubDomains",
      }),
    ),
  );
  app.use(noStore);
  // Inside the headers above, so the answer at the deadline has them too.
  app.use(requestServices(services, { email, payments, wakeJobs, tracing }));

  // Before the limit on the body, because it has its own.
  if (payments !== null) {
    app.route("/api/stripe", payments.webhook);
  }

  app.get("/assets/*", assetOr404);
  app.use(limitBody);

  app.use(
    middleware(async (c, next) => {
      c.set("botCheck", botCheck);
      c.set("callerAddress", callerAddress(c.req.raw, c.env));

      return next();
    }),
  );
  app.route("/api", api);

  if (pages !== undefined) {
    refuseSecretsInPath(pages);
    app.route("/", pages);
  }

  // At start-up: a route that answers the wrong action, or none, is a mistake of the code.
  const manifest = manifestOf(app);

  if (signIn === null) {
    refuseSignedInActions(manifest);
  } else {
    app.route(
      "/auth",
      authRoutes((env) => signIn.identityProvider(signInEnv(env))),
    );
  }

  const about = { name: en.app.name, problems: en.problem, signedIn: signIn !== null };

  publishActions(app, manifest, about);
  mcpDoor(app, manifest, about, signIn);

  app.notFound((c) => problems.notFound(c));
  app.onError(answerFailure);

  return app;
};
