// app: the routes of the actions, under /api. The app adds health and events. The map script mounts
// these alone, because only the app can load the pages of the site.
import { Hono } from "hono";

import { publicArea, signedInArea } from "../areas.ts";
import type { AppEnv } from "../env.ts";
import type { SignInMethods } from "../shell.ts";
import { jobRoutes } from "./jobs.ts";
import { meRoutes } from "./me.ts";
import { orderRoutes } from "./orders.ts";
import { sessionRoutes } from "./sessions.ts";
import { tenantRoutes } from "./tenants.ts";

const noTenants: typeof tenantRoutes = new Hono<AppEnv>();
const noSessions: typeof sessionRoutes = new Hono<AppEnv>();

export const actionApi = (signIn: SignInMethods | null) =>
  new Hono<AppEnv>()
    .route("/public", publicArea(signIn).route("/jobs", jobRoutes).route("/orders", orderRoutes))
    .route(
      "/v1",
      signedInArea(signIn)
        .route("/me", meRoutes)
        .route("/sessions", signIn === null ? noSessions : sessionRoutes)
        .route("/tenants", signIn === null ? noTenants : tenantRoutes),
    );
