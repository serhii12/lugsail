import { Schema } from "effect";

import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import type { SignInProvider } from "../../settings.ts";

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
  // The content of config/deploy.yml, with no comments.
  readonly kamal: Schema.Json;
  // The workflows that call the deploy kit, by path. Null for one that is not turned on.
  readonly callers: Readonly<Record<string, Schema.Json | null>>;
}

const isPublicHttps = (value: string): boolean =>
  URL.canParse(value) && new URL(value).protocol === "https:";

const unfinished = (name: string, value: Schema.Json): ReadonlyArray<string> => {
  const text = JSON.stringify(value);
  const [domain = ""] = PLACEHOLDERS;

  const found = new Set([
    ...(text.match(/<[a-z-]+>/gu) ?? []),
    ...(text.includes(domain) ? [domain] : []),
  ]);

  return [...found].map((placeholder) => `${name} still has the placeholder "${placeholder}".`);
};

const signInProblems = (provider: SignInProvider | null): ReadonlyArray<string> => {
  if (provider === null) {
    return [];
  }

  const wrong = [provider.issuer, provider.jwksUrl].filter((address) => !isPublicHttps(address));

  return [
    ...unfinished("SIGN_IN in settings.ts", { ...provider }),
    ...wrong.map(
      (address) => `SIGN_IN in settings.ts must have https addresses, not "${address}".`,
    ),
    ...(provider.audience === provider.clientId
      ? ["The audience of SIGN_IN in settings.ts must differ from its clientId."]
      : []),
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

// What must be fixed before a deploy, one plain sentence each.
export const deployProblems = ({
  origin,
  signIn,
  kamal,
  callers,
}: Settings): ReadonlyArray<string> => [
  ...unfinished("PRODUCTION_ORIGIN in settings.ts", origin),
  ...(isPublicHttps(origin) && new URL(origin).origin === origin
    ? []
    : ["PRODUCTION_ORIGIN in settings.ts must be https:// and the domain, with nothing after it."]),
  ...signInProblems(signIn),
  ...unfinished("config/deploy.yml", kamal),
  ...(`https://${decodeKamal(kamal).proxy.host}` === origin
    ? []
    : ["proxy.host in config/deploy.yml must be the domain of PRODUCTION_ORIGIN in settings.ts."]),
  ...Object.entries(callers).flatMap(([path, caller]) => callerProblems(path, caller, origin)),
];
