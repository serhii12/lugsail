import { parse } from "node:path";
import { parseArgs } from "node:util";

import { Schema } from "effect";

import { SECRETS } from "#database/cloudflare/secrets";

import { APP_DIR, CF } from "./cf.ts";
import { liveVersions } from "./deploy/live-versions.ts";
import { ended, startAtTerminal } from "./person.ts";
import { runRollback } from "./rollback-run.ts";
import { isAnswering } from "./verify.ts";

const BAD_FLAGS =
  "Give --worker and --origin together: the name of the Worker, in small letters, digits, dashes and underscores, and an https origin with nothing after it, such as https://app.example.com. Nothing changed.";

const BROKEN_CONFIG = `cloudflare.config.ts or settings.ts does not load, or holds a wrong name or origin. Nothing changed. Go on without them:
vp run rollback <commit> --worker <name> --origin <https://...>
- The name: production.name in cloudflare.config.ts of a good commit, or Workers & Pages in the Cloudflare dashboard.
- The origin: PRODUCTION_ORIGIN in settings.ts of a good commit, or "origin" in deploy-verify.json, an artifact of the last deploy on GitHub.`;

// The config can hold anything, whatever its types say.
const isTarget = Schema.is(
  Schema.Struct({
    // The rule of `cf` for the name in a config.
    worker: Schema.String.check(Schema.isPattern(/^[a-z0-9_][a-z0-9_-]*$/u)),
    origin: Schema.String.check(
      Schema.makeFilter(
        (value) =>
          value.startsWith("https://") && URL.canParse(value) && new URL(value).origin === value,
      ),
    ),
  }),
);

const readFlags = (args: ReadonlyArray<string>) => {
  const { tokens } = parseArgs({
    args: [...args],
    allowPositionals: true,
    // Not strict: runRollback refuses what it does not know.
    strict: false,
    tokens: true,
    options: { worker: { type: "string" }, origin: { type: "string" } },
  });

  const ours = tokens.flatMap((token) =>
    token.kind === "option" && ["worker", "origin"].includes(token.name) ? [token] : [],
  );

  const isOurs = (at: number): boolean =>
    ours.some(
      ({ index, inlineValue }) => index === at || (inlineValue === false && index + 1 === at),
    );

  // Not from `values`: a flag with no value is `true` there.
  const valueOf = (name: string): string =>
    ours.findLast((token) => token.name === name)?.value ?? "";

  return {
    given: ours.length > 0,
    worker: valueOf("worker"),
    origin: valueOf("origin"),
    rest: args.filter((_, index) => !isOurs(index)),
  };
};

const readConfig = async () => {
  try {
    const { secrets, worker } = await import("./production.ts");
    const { PRODUCTION_ORIGIN } = await import("../../settings.ts");

    return { worker: worker.name, origin: PRODUCTION_ORIGIN, secrets, cwd: undefined };
  } catch {
    return undefined;
  }
};

// It must start while a feature or the config is broken, so it imports neither here.
await startAtTerminal(async (io) => {
  const { given, worker, origin, rest } = readFlags(io.args);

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

  if (on === undefined || !isTarget(on)) {
    io.tell(given ? BAD_FLAGS : BROKEN_CONFIG);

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
