import { parse } from "node:path";
import { parseArgs } from "node:util";

import { SECRETS } from "#database/cloudflare/secrets";

import { APP_DIR, CF } from "./cf.ts";
import { liveVersions } from "./deploy/live-versions.ts";
import { ended, startAtTerminal } from "./person.ts";
import { runRollback } from "./rollback-run.ts";
import { isAnswering } from "./verify.ts";

const BAD_FLAGS =
  "Give --worker and --origin together: the name of the Worker, in small letters, digits, dashes and underscores, and an https origin with nothing after it, such as https://app.example.com. Nothing changed.";

const BROKEN_CONFIG = `cloudflare.config.ts or settings.ts does not load. Nothing changed. Go on without them:
vp run rollback <commit> --worker <name> --origin <https://...>
- The name: production.name in cloudflare.config.ts of a good commit, or Workers & Pages in the Cloudflare dashboard.
- The origin: PRODUCTION_ORIGIN in settings.ts of a good commit, or "origin" in deploy-verify.json, an artifact of the last deploy on GitHub.`;

const readFlags = (args: ReadonlyArray<string>) => {
  const { values, tokens } = parseArgs({
    args: [...args],
    allowPositionals: true,
    // Not strict: runRollback refuses what it does not know.
    strict: false,
    tokens: true,
    options: { worker: { type: "string" }, origin: { type: "string" } },
  });

  const ours = tokens.filter(
    (token) => token.kind === "option" && ["worker", "origin"].includes(token.name),
  );

  const isOurs = (at: number): boolean =>
    ours.some(
      (token) =>
        token.index === at ||
        (token.kind === "option" && token.inlineValue === false && token.index + 1 === at),
    );

  return {
    given: ours.length > 0,
    worker: String(values["worker"] ?? ""),
    origin: String(values["origin"] ?? ""),
    rest: args.filter((_, index) => !isOurs(index)),
  };
};

// The rule of `cf` for the name in a config.
const isWorkerName = (value: string): boolean => /^[a-z0-9_][a-z0-9_-]*$/u.test(value);

const isHttpsOrigin = (value: string): boolean =>
  value.startsWith("https://") && URL.canParse(value) && new URL(value).origin === value;

const readConfig = async () => {
  try {
    const { secrets, worker } = await import("./production.ts");

    return { worker: worker.name, secrets, origin: undefined, cwd: undefined };
  } catch {
    return undefined;
  }
};

// It must start while a feature or the config is broken, so it imports neither here.
await startAtTerminal(async (io) => {
  const { given, worker, origin, rest } = readFlags(io.args);

  if (given && !(isWorkerName(worker) && isHttpsOrigin(origin))) {
    io.tell(BAD_FLAGS);

    return ended(2);
  }

  const on = given
    ? {
        worker,
        origin,
        // `cf` loads the cloudflare.config.ts of its folder, or of one above it.
        cwd: parse(APP_DIR).root,
        secrets: [
          "CLOUDFLARE_API_TOKEN",
          "CLOUDFLARE_ACCOUNT_ID",
          ...SECRETS.shell,
          ...SECRETS.typed,
        ],
      }
    : await readConfig();

  if (on === undefined) {
    io.tell(BROKEN_CONFIG);

    return ended(2);
  }

  return runRollback(
    { ...io, args: rest },
    {
      worker: on.worker,
      secrets: on.secrets,
      cloud: liveVersions(on.worker, CF, on.cwd),
      folder: APP_DIR,
      isAnswering: (commit) => isAnswering(commit, 2, on.origin),
    },
  );
});
