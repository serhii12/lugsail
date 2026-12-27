// app: the two public documents of the actions, GET /api/openapi.json and GET /api/actions.md. They
// read no cookie and no token, so every caller gets the same bytes, and a cache may keep them.
import type { Hono } from "hono";

import { actionListOf } from "./actions-md.ts";
import type { AppEnv } from "./env.ts";
import { manifestOf } from "./manifest.ts";
import { openApiOf, type Texts } from "./openapi.ts";

export interface About extends Texts {
  // The name of the app, for the title of the document.
  readonly name: string;
  // False when nobody signs in. Then no action is listed with a token in its security.
  readonly signedIn: boolean;
}

interface Documents {
  readonly openapi: string;
  readonly actions: string;
}

const CACHE = "public, max-age=300";

// The first 12 hex characters of the SHA-256 of the published actions.
const versionOf = async (published: string): Promise<string> => {
  const bytes = new TextEncoder().encode(published);
  const digest = await crypto.subtle.digest("SHA-256", bytes);

  return [...new Uint8Array(digest)]
    .slice(0, 6)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

// Made on the first request, not at start-up: the hash is async, and a start-up has one second.
// Only the two strings are kept, never a response or a promise.
const buildDocuments = async (
  app: Pick<Hono<AppEnv>, "routes">,
  about: About,
): Promise<Documents> => {
  const { actions } = manifestOf(app);
  const version = await versionOf(JSON.stringify(actions));

  return {
    openapi: openApiOf(actions, about, version),
    actions: actionListOf(actions, about),
  };
};

// Mounts both documents on the app. Each is built once, the first time a caller asks for it.
export const publishActions = (app: Hono<AppEnv>, about: About): void => {
  let documents: Documents | undefined;

  const documentsOf = async (): Promise<Documents> => {
    if (documents === undefined) {
      documents = await buildDocuments(app, about);
    }

    return documents;
  };

  app.get("/api/openapi.json", async (c) => {
    const { openapi } = await documentsOf();

    return c.body(openapi, 200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": CACHE,
    });
  });

  app.get("/api/actions.md", async (c) => {
    const { actions } = await documentsOf();

    return c.body(actions, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": CACHE,
    });
  });
};
