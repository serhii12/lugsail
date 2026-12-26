export const SIGN_IN_NAMES = [
  "AUTH_ISSUER",
  "AUTH_AUDIENCE",
  "AUTH_JWKS_URL",
  "AUTH_CLIENT_ID",
  "AUTH_CLIENT_SECRET",
  "AUTH_ID_TOKEN_ALG",
] as const;

type SignInName = (typeof SIGN_IN_NAMES)[number];

type SettingName = SignInName | "APP_ORIGIN";

type Values<Name extends string> = Readonly<Partial<Record<Name, string | undefined>>>;

// A setting, and what is wrong with it. Never its value.
type Problems = ReadonlyMap<string, string>;

export const isBlank = (value: string | undefined): boolean => (value ?? "").trim() === "";

export const isHostname = (value: string): boolean =>
  URL.canParse(`https://${value}`) && new URL(`https://${value}`).hostname === value.toLowerCase();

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

  if (name === "APP_ORIGIN" && !isAppOrigin(values[name])) {
    return "must be an https origin with no path, such as https://app.example.com";
  }

  if ((name === "AUTH_ISSUER" || name === "AUTH_JWKS_URL") && !isHttps(values[name])) {
    return "must be a real https address";
  }

  return name === "AUTH_AUDIENCE" && values.AUTH_AUDIENCE === values.AUTH_CLIENT_ID
    ? "must differ from AUTH_CLIENT_ID"
    : undefined;
};

const problemsOf = (names: ReadonlyArray<SettingName>, values: Values<SettingName>): Problems =>
  new Map(
    names.flatMap((name) => {
      const wrong = wrongValue(name, values);

      return wrong === undefined ? [] : [[name, wrong] as const];
    }),
  );

// Sign-in sends people back to the app, so it needs the origin too.
export const signInProblems = (values: Values<SettingName>): Problems =>
  problemsOf(["APP_ORIGIN", ...SIGN_IN_NAMES], values);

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
