import { appUrl } from "../../database/postgres/local.ts";
import { readSettings } from "./env.ts";
import { local } from "./local.ts";
import { openServer } from "./server.ts";

// For the dev server, which serves the files itself.
export const openLocalServer = () =>
  openServer({
    program: local,
    settings: readSettings({ DATABASE_URL: appUrl("lugsail_dev") }),
    files: { fetch: () => Promise.resolve(new Response(null, { status: 404 })) },
    tracing: null,
  });
