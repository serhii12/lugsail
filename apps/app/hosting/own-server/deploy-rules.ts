import { Schema } from "effect";

import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import type { SignInProvider } from "../../settings.ts";
import { settingsProblems } from "../../src/server/app/settings-rules.ts";

const Kamal = Schema.Struct({ proxy: Schema.Struct({ host: Schema.String }) });

// Only the deploy and the rollback have an address.
const Caller = Schema.Struct({
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({ with: Schema.Struct({ app_url: Schema.optionalKey(Schema.String) }) }),
  ),
});

const decodeKamal = Schema.decodeUnknownSync(Kamal);
const decodeCaller = Schema.decodeUnknownSync(Caller);

interface Settings {
  readonly origin: string;
  readonly signIn: SignInProvider | null;
  // The content of config/deploy.yml, with no comments. Null when there is no such file.
  readonly kamal: Schema.Json | null;
  // The workflows that call the deploy kit, by path. Null for one that is not turned on.
  readonly callers: Readonly<Record<string, Schema.Json | null>>;
}

const unfinished = (name: string, value: Schema.Json): ReadonlyArray<string> => {
  const text = JSON.stringify(value);
  const [domain = ""] = PLACEHOLDERS;

  const found = new Set([
    ...(text.match(/<[a-z-]+>/gu) ?? []),
    ...(text.includes(domain) ? [domain] : []),
  ]);

  return [...found].map((placeholder) => `${name} still has the placeholder "${placeholder}".`);
};

// The rules of the running app. Only the deploy can say whether the secret has a value.
const settingProblems = (
  origin: string,
  provider: SignInProvider | null,
): ReadonlyArray<string> => {
  const values = {
    APP_ORIGIN: origin,
    AUTH_ISSUER: provider?.issuer,
    AUTH_JWKS_URL: provider?.jwksUrl,
    AUTH_AUDIENCE: provider?.audience,
    AUTH_CLIENT_ID: provider?.clientId,
    AUTH_ID_TOKEN_ALG: provider?.idTokenAlgorithm,
    AUTH_CLIENT_SECRET: "set later",
  };

  const wrong = settingsProblems(values, {
    signIn: provider !== null,
    botCheck: false,
    email: false,
    payments: false,
  });

  return [
    ...unfinished("PRODUCTION_ORIGIN in settings.ts", origin),
    ...unfinished("SIGN_IN in settings.ts", provider === null ? null : { ...provider }),
    ...[...wrong].map(([name, problem]) => `${name}, from settings.ts, ${problem}.`),
  ];
};

const callerProblems = (path: string, caller: Schema.Json | null, origin: string) => {
  if (caller === null) {
    return [`${path} does not exist, so nothing deploys. docs/deploy.md says when to add it.`];
  }

  const urls = Object.values(decodeCaller(caller).jobs).flatMap((job) => job.with.app_url ?? []);

  return [
    ...unfinished(path, caller),
    ...urls.flatMap((url) =>
      url === origin ? [] : [`app_url in ${path} must be ${origin}, as in settings.ts.`],
    ),
  ];
};

const kamalProblems = (kamal: Schema.Json | null, origin: string): ReadonlyArray<string> => {
  if (kamal === null) {
    return ["config/deploy.yml does not exist."];
  }

  return [
    ...unfinished("config/deploy.yml", kamal),
    ...(`https://${decodeKamal(kamal).proxy.host}` === origin
      ? []
      : [
          "proxy.host in config/deploy.yml must be the domain of PRODUCTION_ORIGIN in settings.ts.",
        ]),
  ];
};

// What must be fixed before a deploy, one plain sentence each.
export const deployProblems = ({
  origin,
  signIn,
  kamal,
  callers,
}: Settings): ReadonlyArray<string> => [
  ...settingProblems(origin, signIn),
  ...kamalProblems(kamal, origin),
  ...Object.entries(callers).flatMap(([path, caller]) => callerProblems(path, caller, origin)),
];
