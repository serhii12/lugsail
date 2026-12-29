import type { Hono } from "hono";

import { sha256Hex } from "../foundation/crypto.ts";
import { actionListOf } from "./actions-md.ts";
import { publicLimit } from "./areas.ts";
import type { AppEnv } from "./env.ts";
import type { Manifest } from "./manifest.ts";
import { type About, openApiOf } from "./openapi.ts";

interface Documents {
  readonly openapi: string;
  readonly actions: string;
}

// The documents read no cookie and no token, so every caller gets the same bytes.
const CACHE = "public, max-age=300";

// On the first request, not at start-up: the hash is async, and a start-up has one second. Never
// keep a response or a promise.
const buildDocuments = async (
  { actions }: Pick<Manifest, "actions">,
  about: About,
): Promise<Documents> => {
  const version = (await sha256Hex(JSON.stringify(actions))).slice(0, 12);

  return {
    openapi: openApiOf(actions, about, version),
    actions: actionListOf(actions, about),
  };
};

export const publishActions = (
  app: Hono<AppEnv>,
  manifest: Pick<Manifest, "actions">,
  about: About,
): void => {
  let documents: Documents | undefined;

  const documentsOf = async (): Promise<Documents> => {
    if (documents === undefined) {
      documents = await buildDocuments(manifest, about);
    }

    return documents;
  };

  app.get("/api/openapi.json", publicLimit, async (c) => {
    const { openapi } = await documentsOf();

    return c.body(openapi, 200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": CACHE,
    });
  });

  app.get("/api/actions.md", publicLimit, async (c) => {
    const { actions } = await documentsOf();

    return c.body(actions, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": CACHE,
    });
  });
};
