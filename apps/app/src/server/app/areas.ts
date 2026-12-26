import { Hono } from "hono";

import type { AppEnv } from "./env.ts";
import { authenticate } from "./middleware/authenticate.ts";
import { middleware } from "./middleware/known.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { problems } from "./problem.ts";
import type { SignInMethods } from "./shell.ts";

// For actions that anyone may run. It reads no cookie and no token, so an expired session never
// stops a public action, and the limit counts by IP.
export const publicArea = () =>
  new Hono<AppEnv>().use(rateLimit("public", (env) => env.API_LIMITER));

const nothingHere = middleware(async (c) => problems.notFound(c));

// For everything else. With sign-in off there is nothing here.
export const signedInArea = (signIn: SignInMethods | null) =>
  new Hono<AppEnv>()
    // First, per IP: a request with a bad token or cookie still costs a check, so it counts.
    .use(rateLimit("ip", (env) => env.IP_LIMITER))
    .use(signIn === null ? nothingHere : authenticate(signIn.resolveKey))
    .use(rateLimit("api", (env) => env.API_LIMITER));
