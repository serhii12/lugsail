import { Option, Schema } from "effect";

import { isHostname } from "../../../hosting/addresses.ts";
import type { SignInProvider } from "../../../settings.ts";

const SIGN_IN_NAMES = ["AUTH_PROVIDERS", "AUTH_CLIENT_SECRET"] as const;

type SignInName = (typeof SIGN_IN_NAMES)[number];

type SettingName = SignInName | "APP_ORIGIN";

type Values<Name extends string> = Readonly<Partial<Record<Name, string | undefined>>>;

// A setting, and what is wrong with it. Never its value.
type Problems = ReadonlyMap<string, string>;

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

type ProviderRecord = Readonly<Record<string, string>>;

const Records = Schema.fromJsonString(
  Schema.Array(Schema.Record(Schema.String, Schema.String)).check(Schema.isMinLength(1)),
);

const decodeRecords = Schema.decodeUnknownOption(Records);

// The providers as they are written, also with mistakes in them. None when the text is no such list.
const readRecords = (text = ""): ReadonlyArray<ProviderRecord> =>
  Option.getOrElse(decodeRecords(text), () => []);

const providerField = (index: number, field: string): string => `AUTH_PROVIDERS[${index}].${field}`;

// The database takes no longer one. A token names its issuer as text, so a space would never match.
const isIssuer = (value: string): boolean =>
  value.length <= 2_048 && /^https:\/\/[^\s?#]+$/u.test(value) && isHttps(value);

const oneOf = (allowed: ReadonlyArray<string>, value: string): string | undefined =>
  allowed.includes(value) ? undefined : `must be one of ${allowed.join(", ")}`;

type FieldRule = (value: string, record: ProviderRecord) => string | undefined;

// A new field of SignInProvider does not compile without its rule.
const FIELD_RULES: Readonly<Record<keyof SignInProvider, FieldRule>> = {
  issuer: (value) =>
    isIssuer(value) ? undefined : "must be a real https address, with no query and no fragment",
  jwksUrl: (value) => (isHttps(value) ? undefined : "must be a real https address"),
  audience: (value, { clientId }) =>
    value === clientId ? "must differ from the clientId of this provider" : undefined,
  clientId: () => undefined,
  idTokenAlgorithm: (value) => oneOf(ALGORITHMS, value),
  registration: (value) => oneOf(["open", "linked"], value),
};

// Two issuers that differ only here would be two users for one person.
const sameIssuer = (issuer = ""): string =>
  (URL.canParse(issuer) ? new URL(issuer).href : issuer).replace(/\/+$/u, "");

const recordProblems = (record: ProviderRecord, index: number) => [
  ...Object.entries(FIELD_RULES).flatMap(([field, rule]) => {
    const value = record[field];
    const wrong = value === undefined || isBlank(value) ? "is empty" : rule(value, record);

    return wrong === undefined ? [] : [[providerField(index, field), wrong] as const];
  }),
  ...Object.keys(record).flatMap((field) =>
    Object.hasOwn(FIELD_RULES, field)
      ? []
      : [[providerField(index, field), "is not a field"] as const],
  ),
];

const listProblems = (records: ReadonlyArray<ProviderRecord>) => {
  const issuers = records.map(({ issuer }) => sameIssuer(issuer));

  return [
    ...issuers.flatMap((issuer, index) =>
      issuers.indexOf(issuer) === index
        ? []
        : [[providerField(index, "issuer"), "is the issuer of another provider too"] as const],
    ),
    ...(records.length === 1 && records[0]?.["registration"] === "linked"
      ? [
          [
            providerField(0, "registration"),
            "must be open when there is no other provider",
          ] as const,
        ]
      : []),
  ];
};

const providersProblems = (text: string | undefined) => {
  const records = readRecords(text);

  if (records.length === 0) {
    return [["AUTH_PROVIDERS", "must be a list of providers, with texts as values"] as const];
  }

  return [...records.flatMap(recordProblems), ...listProblems(records)];
};

const isFake = (address = ""): boolean =>
  URL.canParse(address) && new URL(address).hostname.endsWith(".e2e");

// The fake provider of the local modes lives on a .e2e host. Only a deploy check may refuse it.
export const fakeProviderProblems = (providers: string | undefined) =>
  readRecords(providers).flatMap((record, index) =>
    (["issuer", "jwksUrl"] as const).flatMap((field) =>
      isFake(record[field])
        ? [[providerField(index, field), "must be a real https address"] as const]
        : [],
    ),
  );

// Sign-in sends people back to the app, so it needs the origin too.
export const signInProblems = (values: Values<SettingName>): Problems =>
  new Map([
    ...(isBlank(values.AUTH_PROVIDERS) ? [] : providersProblems(values.AUTH_PROVIDERS)),
    ...problemsOf(["APP_ORIGIN", ...SIGN_IN_NAMES], values),
  ]);

// What is wrong with the address of a mail, or undefined.
export const mailAddressProblem = (address: string): string | undefined => {
  const host = /^[^\s@,;:<>"]+@([^\s@,;:<>"]+)$/u.exec(address)?.[1] ?? "";

  return host.includes(".") && isHostname(host)
    ? undefined
    : "must be one address and no name, such as hello@mail.harbor.example";
};

// What would make a request or a job fail, for the parts that are on.
export const settingsProblems = (
  env: Values<SettingName | "TURNSTILE_SECRET_KEY" | "RESEND_API_KEY">,
  on: { readonly signIn: boolean; readonly botCheck: boolean; readonly email: boolean },
): Problems =>
  new Map([
    ...problemsOf(["APP_ORIGIN"], env),
    ...(on.botCheck && isBlank(env.TURNSTILE_SECRET_KEY)
      ? [["TURNSTILE_SECRET_KEY", "is empty"] as const]
      : []),
    ...(on.email && isBlank(env.RESEND_API_KEY) ? [["RESEND_API_KEY", "is empty"] as const] : []),
    ...(on.signIn ? signInProblems(env) : []),
  ]);
