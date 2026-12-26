// The deploy check and the running app both read these rules, so that they cannot disagree.

export const SIGN_IN_NAMES = [
  "AUTH_ISSUER",
  "AUTH_AUDIENCE",
  "AUTH_JWKS_URL",
  "AUTH_CLIENT_ID",
  "AUTH_CLIENT_SECRET",
  "AUTH_ID_TOKEN_ALG",
] as const;

type SignInName = (typeof SIGN_IN_NAMES)[number];

type Values<Name extends string> = Readonly<Partial<Record<Name, string | undefined>>>;

// A setting, and what is wrong with it. Never its value.
type Problems = ReadonlyMap<string, string>;

export const isBlank = (value: string | undefined): boolean => (value ?? "").trim() === "";

const isHttps = (value = ""): boolean =>
  URL.canParse(value) && new URL(value).protocol === "https:";

const wrongValue = (name: SignInName, values: Values<SignInName>): string | undefined => {
  if (isBlank(values[name])) {
    return "is empty";
  }

  if ((name === "AUTH_ISSUER" || name === "AUTH_JWKS_URL") && !isHttps(values[name])) {
    return "must be a real https address";
  }

  return name === "AUTH_AUDIENCE" && values.AUTH_AUDIENCE === values.AUTH_CLIENT_ID
    ? "must differ from AUTH_CLIENT_ID"
    : undefined;
};

export const signInProblems = (values: Values<SignInName>): Problems =>
  new Map(
    SIGN_IN_NAMES.flatMap((name) => {
      const wrong = wrongValue(name, values);

      return wrong === undefined ? [] : [[name, wrong] as const];
    }),
  );

// What would make a request fail, for the parts that are on.
export const settingsProblems = (
  env: Values<SignInName | "APP_ORIGIN" | "TURNSTILE_SECRET_KEY">,
  on: { readonly signIn: boolean; readonly botCheck: boolean },
): Problems => {
  const needed = on.botCheck
    ? (["APP_ORIGIN", "TURNSTILE_SECRET_KEY"] as const)
    : (["APP_ORIGIN"] as const);

  return new Map([
    ...needed.flatMap((name) => (isBlank(env[name]) ? [[name, "is empty"] as const] : [])),
    ...(on.signIn ? signInProblems(env) : []),
  ]);
};
