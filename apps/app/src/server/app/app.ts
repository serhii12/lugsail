import { Hono } from "hono";
import type { ApplyGlobalResponse } from "hono/client";

import type { HostEnv } from "../../../hosting/host.ts";
import type { AppEnv } from "./env.ts";
import type { PaymentProblem, ProblemBody } from "./problem.ts";
import { actionApi } from "./routes/actions.ts";
import { deployStatusRoutes } from "./routes/deploy-status.ts";
import { eventRoutes } from "./routes/events.ts";
import { healthRoutes, type Readiness, readinessOf } from "./routes/health.ts";
import { type AppDependencies, createShell } from "./shell.ts";

export type { AppDependencies };

// Every handler is chained, so the route tree is one type: AppType.
const createApi = (
  dependencies: Pick<AppDependencies, "signIn" | "payments">,
  readiness: Readiness,
) =>
  new Hono<AppEnv>()
    .route("/health", healthRoutes(readiness))
    .route("/events", eventRoutes)
    .route("/", actionApi(dependencies));

// Hono cannot infer the responses of middleware, notFound and onError per route.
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

export type AppType = ApplyGlobalResponse<ReturnType<typeof createApi>, GlobalProblems>;

export const createApp = <E extends HostEnv = HostEnv>(
  dependencies: AppDependencies<E>,
): Hono<AppEnv> => {
  const readiness = readinessOf(dependencies);
  // Add the pages made from data here.
  const pages = new Hono<AppEnv>().route("/", deployStatusRoutes(readiness));

  return createShell(dependencies, createApi(dependencies, readiness), pages);
};
