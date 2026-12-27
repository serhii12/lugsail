export const SIGN_IN_NAMES = [
  "AUTH_ISSUER",
  "AUTH_AUDIENCE",
  "AUTH_JWKS_URL",
  "AUTH_CLIENT_ID",
  "AUTH_CLIENT_SECRET",
  "AUTH_ID_TOKEN_ALG",
] as const;

type SignInName = (typeof SIGN_IN_NAMES)[number];

const STRIPE_NAMES = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_API"] as const;

type StripeName = (typeof STRIPE_NAMES)[number];

export const STRIPE_ADDRESS = "https://api.stripe.com";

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

export const stripeProblems = (values: Values<StripeName | "APP_ORIGIN">): Problems =>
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
): Problems =>
  new Map([
    ...problemsOf(["APP_ORIGIN"], env),
    ...(on.botCheck && isBlank(env.TURNSTILE_SECRET_KEY)
      ? [["TURNSTILE_SECRET_KEY", "is empty"] as const]
      : []),
    ...(on.email && isBlank(env.RESEND_API_KEY) ? [["RESEND_API_KEY", "is empty"] as const] : []),
    ...(on.payments ? stripeProblems(env) : []),
    ...(on.signIn ? signInProblems(env) : []),
  ]);
