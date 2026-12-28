import { Option, Schema } from "effect";

import { isHostname } from "../../../hosting/addresses.ts";
import type { SignInProvider } from "../../../settings.ts";

const SIGN_IN_NAMES = ["AUTH_PROVIDERS", "AUTH_CLIENT_SECRET"] as const;

type SignInName = (typeof SIGN_IN_NAMES)[number];

const STRIPE_NAMES = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_API"] as const;

type StripeName = (typeof STRIPE_NAMES)[number];

export const STRIPE_ADDRESS = "https://api.stripe.com";

type SettingName = SignInName | "APP_ORIGIN";

type Values<Name extends string> = Readonly<Partial<Record<Name, string | undefined>>>;

// A setting, and what is wrong with it. Never its value.
type Problems = ReadonlyMap<string, string>;

// Who reads the problems. The log and the trace never get the name of an unknown field: a mistake in the
// list can put anything there. A deploy check names it, and also refuses the fake provider, which the
// local modes need.
type Reader = "log" | "deploy";

export const isBlank = (value: string | undefined): boolean => (value ?? "").trim() === "";

const isHttps = (value = ""): boolean =>
  URL.canParse(value) && new URL(value).protocol === "https:";

// The local modes serve plain http on the machine of the developer, and only there.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// An origin as a browser sends it, so that it can be compared as it is.
const isAppOrigin = (value = ""): boolean => {
  if (!URL.canParse(value) || new URL(value).origin !== value) {
    return false;
  }

  const { protocol, hostname } = new URL(value);

  return protocol === "https:" || (protocol === "http:" && LOCAL_HOSTS.has(hostname));
};

const wrongValue = (name: SettingName, values: Values<SettingName>): string | undefined => {
  if (isBlank(values[name])) {
    return "is empty";
  }

  return name === "APP_ORIGIN" && !isAppOrigin(values[name])
    ? "must be an https origin with no path, such as https://app.example.com"
    : undefined;
};

const problemsOf = (names: ReadonlyArray<SettingName>, values: Values<SettingName>): Problems =>
  new Map(
    names.flatMap((name) => {
      const wrong = wrongValue(name, values);

      return wrong === undefined ? [] : [[name, wrong] as const];
    }),
  );

export const ALGORITHMS = ["RS256", "ES256", "EdDSA"] as const satisfies ReadonlyArray<
  SignInProvider["idTokenAlgorithm"]
>;

// Every field but `scopes`, which is no text.
type ProviderRecord = Readonly<Record<string, string>>;

interface Written {
  readonly record: ProviderRecord;
  readonly scopes: Schema.Json | undefined;
}

const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
);

const decodeRecords = Schema.decodeUnknownOption(
  Schema.Array(Schema.Record(Schema.String, Schema.String)),
);

// The providers as they are written, also with mistakes in them. None when the text is no such list.
const readRecords = (text = ""): ReadonlyArray<Written> => {
  const list = Option.getOrElse(decodeList(text), () => []);
  const records = decodeRecords(list.map(({ scopes: _scopes, ...record }) => record));

  return Option.getOrElse(records, () => []).map((record, index) => ({
    record,
    scopes: list[index]?.["scopes"],
  }));
};

const providerField = (index: number, field: string): string => `AUTH_PROVIDERS[${index}].${field}`;

// The database takes no longer one. A token names its issuer as text, so a space would never match.
const isIssuer = (value: string): boolean =>
  value.length <= 2_048 && /^https:\/\/[^\s?#]+$/u.test(value) && isHttps(value);

const oneOf = (allowed: ReadonlyArray<string>, value: string): string | undefined =>
  allowed.includes(value) ? undefined : `must be one of ${allowed.join(", ")}`;

// The address of the MCP door, and the audience of a token for it. The door is at this one address.
export const mcpAddress = (appOrigin: string): string => new URL("/mcp", appOrigin).href;

// An ID token has the client ID as its audience, so it would open the door.
const isMcpAddress = (value: string, appOrigin = ""): boolean =>
  URL.canParse("/mcp", appOrigin) && value === mcpAddress(appOrigin);

type FieldRule = (
  value: string,
  record: ProviderRecord,
  appOrigin: string | undefined,
) => string | undefined;

// A new field of SignInProvider does not compile without its rule.
const FIELD_RULES: Readonly<Record<Exclude<keyof SignInProvider, "scopes">, FieldRule>> = {
  issuer: (value) =>
    isIssuer(value) ? undefined : "must be a real https address, with no query and no fragment",
  jwksUrl: (value) => (isHttps(value) ? undefined : "must be a real https address"),
  audience: (value, { clientId }) =>
    value === clientId ? "must differ from the clientId of this provider" : undefined,
  clientId: (value, _record, appOrigin) =>
    isMcpAddress(value, appOrigin) ? "must differ from /mcp at APP_ORIGIN" : undefined,
  idTokenAlgorithm: (value) => oneOf(ALGORITHMS, value),
  registration: (value) => oneOf(["open", "linked"], value),
};

// A name goes between quotes in a header, so it has the characters that RFC 6749 gives a scope: ASCII that
// prints, with no space, no quote and no backslash.
const ScopeName = Schema.String.check(Schema.isPattern(/^(?!.*["\\])[!-~]+$/u));

const decodeScopes = Schema.decodeUnknownOption(
  Schema.NullOr(Schema.Struct({ read: ScopeName, write: ScopeName })),
  { onExcessProperty: "error" },
);

const areScopes = (value: Schema.Json | undefined): boolean =>
  Option.exists(decodeScopes(value), (scopes) => scopes === null || scopes.read !== scopes.write);

const unknownFields = (record: ProviderRecord): ReadonlyArray<string> =>
  Object.keys(record).filter((field) => !Object.hasOwn(FIELD_RULES, field));

// Two issuers that differ only here would be two users for one person.
const sameIssuer = (issuer = ""): string =>
  (URL.canParse(issuer) ? new URL(issuer).href : issuer).replace(/\/+$/u, "");

// The fake provider of the local modes lives on a .e2e host.
const isFake = (address = ""): boolean =>
  URL.canParse(address) && new URL(address).hostname.endsWith(".e2e");

const recordProblems = (
  { record, scopes }: Written,
  index: number,
  { APP_ORIGIN }: Values<SettingName>,
  reader: Reader,
) => [
  ...Object.entries(FIELD_RULES).flatMap(([field, rule]) => {
    const value = record[field];

    const wrong =
      value === undefined || isBlank(value) ? "is empty" : rule(value, record, APP_ORIGIN);

    return wrong === undefined ? [] : [[providerField(index, field), wrong] as const];
  }),
  ...(areScopes(scopes)
    ? []
    : [
        [
          providerField(index, "scopes"),
          "must be null, or a read and a write that differ, with no space, quote or backslash in them",
        ] as const,
      ]),
  ...unknownFields(record).map((field) =>
    reader === "deploy"
      ? ([providerField(index, field), "is not a field"] as const)
      : ([`AUTH_PROVIDERS[${index}]`, "has an unknown field"] as const),
  ),
  ...(["issuer", "jwksUrl"] as const).flatMap((field) =>
    reader === "deploy" && isFake(record[field])
      ? [[providerField(index, field), "must be a real https address"] as const]
      : [],
  ),
];

const listProblems = (records: ReadonlyArray<Written>) => {
  const issuers = records.map(({ record }) => sameIssuer(record["issuer"]));

  return [
    ...issuers.flatMap((issuer, index) =>
      issuers.indexOf(issuer) === index
        ? []
        : [[providerField(index, "issuer"), "is the issuer of another provider too"] as const],
    ),
    ...(records.length === 1 && records[0]?.record["registration"] === "linked"
      ? [
          [
            providerField(0, "registration"),
            "must be open when there is no other provider",
          ] as const,
        ]
      : []),
  ];
};

const providersProblems = (values: Values<SettingName>, reader: Reader) => {
  const records = readRecords(values.AUTH_PROVIDERS);

  if (records.length === 0) {
    return [["AUTH_PROVIDERS", "must be a list of providers, with texts as values"] as const];
  }

  return [
    ...records.flatMap((written, index) => recordProblems(written, index, values, reader)),
    ...listProblems(records),
  ];
};

// Sign-in sends people back to the app, so it needs the origin too.
export const signInProblems = (values: Values<SettingName>, reader: Reader = "log"): Problems =>
  new Map([
    ...(isBlank(values.AUTH_PROVIDERS) ? [] : providersProblems(values, reader)),
    ...problemsOf(["APP_ORIGIN", ...SIGN_IN_NAMES], values),
  ]);

// What is wrong with the address of a mail, or undefined.
export const mailAddressProblem = (address: string): string | undefined => {
  const host = /^[^\s@,;:<>"]+@([^\s@,;:<>"]+)$/u.exec(address)?.[1] ?? "";

  return host.includes(".") && isHostname(host)
    ? undefined
    : "must be one address and no name, such as hello@mail.harbor.example";
};

// Only the local modes have an http origin. There, the key may be one of a sandbox.
const isLocal = (origin = ""): boolean => origin.startsWith("http:");

// A secret key (sk_live_) can move money, and one of a sandbox sells for nothing.
const isGoodKey = (key: string, origin: string | undefined): boolean =>
  key.startsWith("rk_live_") || (isLocal(origin) && key.startsWith("rk_"));

const stripeProblem = (
  name: StripeName,
  values: Values<StripeName | "APP_ORIGIN">,
): string | undefined => {
  const value = values[name] ?? "";

  if (isBlank(value)) {
    return "is empty";
  }

  if (name === "STRIPE_API") {
    return value === STRIPE_ADDRESS || isLocal(values.APP_ORIGIN)
      ? undefined
      : `must be ${STRIPE_ADDRESS}`;
  }

  if (name === "STRIPE_WEBHOOK_SECRET") {
    return value.startsWith("whsec_")
      ? undefined
      : "must be the signing secret of the webhook, which starts with whsec_";
  }

  return isGoodKey(value, values.APP_ORIGIN)
    ? undefined
    : "must be a live key with chosen rights, which starts with rk_live_";
};

const stripeProblems = (values: Values<StripeName | "APP_ORIGIN">): Problems =>
  new Map(
    STRIPE_NAMES.flatMap((name) => {
      const wrong = stripeProblem(name, values);

      return wrong === undefined ? [] : [[name, wrong] as const];
    }),
  );

// What does not fit between PAYMENTS in settings.ts and the actions with a price, or undefined.
export const paymentsProblem = (
  areOn: boolean,
  priced: ReadonlyArray<string>,
): string | undefined => {
  if (areOn) {
    return priced.length === 0 ? "is set, but no action has a price" : undefined;
  }

  return priced.length === 0
    ? undefined
    : `is null, but these actions have a price: ${priced.join(", ")}`;
};

interface On {
  readonly signIn: boolean;
  readonly botCheck: boolean;
  readonly email: boolean;
  readonly payments: boolean;
}

// What would make a request or a job fail, for the parts that are on.
export const settingsProblems = (
  env: Values<SettingName | StripeName | "TURNSTILE_SECRET_KEY" | "RESEND_API_KEY">,
  on: On,
  reader: Reader = "log",
): Problems =>
  new Map([
    ...problemsOf(["APP_ORIGIN"], env),
    ...(on.botCheck && isBlank(env.TURNSTILE_SECRET_KEY)
      ? [["TURNSTILE_SECRET_KEY", "is empty"] as const]
      : []),
    ...(on.email && isBlank(env.RESEND_API_KEY) ? [["RESEND_API_KEY", "is empty"] as const] : []),
    ...(on.payments ? stripeProblems(env) : []),
    ...(on.signIn ? signInProblems(env, reader) : []),
  ]);
