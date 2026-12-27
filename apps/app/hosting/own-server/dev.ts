import { appUrl } from "../../database/postgres/local.ts";
import { readSettings } from "./env.ts";
import { local } from "./local.ts";
import { openServer } from "./server.ts";

const LOCAL_URL = appUrl("lugsail_dev");

// For the dev server, which serves the files itself.
export const openLocalServer = () => {
  const opened = openServer({
    program: local,
    settings: readSettings({ DATABASE_URL: LOCAL_URL }),
    files: { fetch: () => Promise.resolve(new Response(null, { status: 404 })) },
    tracing: null,
  });

  opened.startJobs();

  return opened;
};
