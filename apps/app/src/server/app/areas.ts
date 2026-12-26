import { Hono } from "hono";

import type { AppEnv } from "./env.ts";
import { authenticate, recognizeToken } from "./middleware/authenticate.ts";
import { middleware } from "./middleware/known.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { problems } from "./problem.ts";
import type { SignInMethods } from "./shell.ts";

const nothingHere = middleware(async (c) => problems.notFound(c));
const nobodyKnown = middleware(async (_c, next) => next());

// For actions that anyone may run. It reads no cookie, and a bad token counts as none, so an expired
// one never stops a public action. The limit counts by IP.
export const publicArea = (signIn: SignInMethods | null) =>
  new Hono<AppEnv>()
    .use(rateLimit("public", (env) => env.API_LIMITER))
    .use(signIn === null ? nobodyKnown : recognizeToken(signIn.resolveKey));

// For everything else. With sign-in off there is nothing here.
export const signedInArea = (signIn: SignInMethods | null) =>
  new Hono<AppEnv>()
    // First, per IP: a request with a bad token or cookie still costs a check, so it counts.
    .use(rateLimit("ip", (env) => env.IP_LIMITER))
    .use(signIn === null ? nothingHere : authenticate(signIn.resolveKey))
    .use(rateLimit("api", (env) => env.API_LIMITER));
