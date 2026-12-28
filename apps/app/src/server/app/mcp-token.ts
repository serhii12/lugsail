// app: how the MCP door reads a token, and how it tells software to get a better one. The gate says
// who may call what. This only words it as OAuth does: https://www.rfc-editor.org/rfc/rfc9728
import type { Context, Hono, MiddlewareHandler } from "hono";

import type { SignInProvider } from "../../../settings.ts";
import { publicLimit } from "./areas.ts";
import type { AppEnv } from "./env.ts";
import { acceptBearer } from "./middleware/authenticate.ts";
import { middleware } from "./middleware/known.ts";
import { problem } from "./problem.ts";
import { mcpAddress } from "./settings-rules.ts";
import type { SignInMethods } from "./shell.ts";
import { signInEnv } from "./sign-in-env.ts";

// Where RFC 9728 puts the metadata of /mcp.
const METADATA = "/.well-known/oauth-protected-resource/mcp";

type Needs = "read" | "write";

// A write names both. A client that asks for exactly these names then keeps its right to read.
const namesOf = (scopes: SignInProvider["scopes"], needs: Needs): string | null => {
  if (scopes === null) {
    return null;
  }

  return needs === "read" ? scopes.read : `${scopes.read} ${scopes.write}`;
};

// Null when two providers have other names, because nobody knows yet which one the caller uses.
const sharedNamesOf = (c: Context<AppEnv>, needs: Needs): string | null => {
  const { providers } = signInEnv(c.env);
  const [names = null, ...others] = new Set(providers.map(({ scopes }) => namesOf(scopes, needs)));

  return others.length === 0 ? names : null;
};

const headerOf = (parts: Readonly<Record<string, string | null>>) => ({
  "WWW-Authenticate": `Bearer ${Object.entries(parts)
    .flatMap(([name, value]) => (value === null ? [] : [`${name}="${value}"`]))
    .join(", ")}`,
});

const metadataAddress = (c: Context<AppEnv>): string => new URL(METADATA, c.env.APP_ORIGIN).href;

// For a call that needs someone signed in.
export const askForToken = (c: Context<AppEnv>, needs: Needs) =>
  headerOf({ scope: sharedNamesOf(c, needs), resource_metadata: metadataAddress(c) });

// For a token whose scopes do not cover the call.
export const askForScope = (c: Context<AppEnv>, needs: Needs) =>
  headerOf({
    error: "insufficient_scope",
    scope: namesOf(c.var.tokenScopes ?? null, needs),
    resource_metadata: metadataAddress(c),
  });

// A bad token is refused also for a tool that needs none, so that the client gets a new one. With
// sign-in off, every token is bad and there is no place to get one.
export const readToken = (signIn: SignInMethods | null): MiddlewareHandler<AppEnv> =>
  middleware(async (c, next) => {
    if (c.req.header("authorization") === undefined) {
      return next();
    }

    if (signIn !== null && (await acceptBearer(c, signIn.resolveKey, "mcp")) === "accepted") {
      return next();
    }

    return problem(c, {
      status: 401,
      code: "unauthenticated",
      headers: headerOf({
        error: "invalid_token",
        resource_metadata: signIn === null ? null : metadataAddress(c),
      }),
    });
  });

// Says where to get a token for the door.
export const serveMetadata = (app: Hono<AppEnv>): void => {
  app.get(METADATA, publicLimit, (c) => {
    const read = sharedNamesOf(c, "read");

    return c.json(
      {
        resource: mcpAddress(c.env.APP_ORIGIN),
        authorization_servers: signInEnv(c.env).providers.map(({ issuer }) => issuer),
        bearer_methods_supported: ["header"],
        // The least that is of use. A challenge asks for more when a call needs it.
        ...(read !== null && { scopes_supported: [read] }),
        resource_documentation: new URL("/api/actions.md", c.env.APP_ORIGIN).href,
      },
      200,
    );
  });
};
