import { Hono } from "hono";

import type { AppEnv } from "./env.ts";
import { authenticate, recognizeToken } from "./middleware/authenticate.ts";
import { middleware } from "./middleware/known.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { problems } from "./problem.ts";
import type { SignInMethods } from "./shell.ts";

const nothingHere = middleware(async (c) => problems.notFound(c), "signed-in");
const nobodyKnown = middleware(async (_c, next) => next(), "public");

// First, per IP: a request with a bad token or cookie still costs a check, so it counts.
export const addressLimit = rateLimit("ip", (env) => env.IP_LIMITER);

// Counts by IP, or by user after a good token.
export const publicLimit = rateLimit("public", (env) => env.API_LIMITER);

// For actions that anyone may run. It reads no cookie, and a bad token counts as none, so an expired
// one never stops a public action. The limit counts by IP.
export const publicArea = (signIn: SignInMethods | null) =>
  new Hono<AppEnv>()
    .use(publicLimit)
    .use(signIn === null ? nobodyKnown : recognizeToken(signIn.resolveKey));

// For everything else. With sign-in off there is nothing here.
export const signedInArea = (signIn: SignInMethods | null) =>
  new Hono<AppEnv>()
    .use(addressLimit)
    .use(signIn === null ? nothingHere : authenticate(signIn.resolveKey))
    .use(rateLimit("api", (env) => env.API_LIMITER));
